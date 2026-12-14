use std::{
    collections::BTreeSet,
    fs::{self, File},
    io::{self, Read},
    path::{Path, PathBuf},
};

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager, State};

#[derive(Default, Serialize)]
pub struct Discovery {
    entries: Vec<Entry>,
    notes: Vec<String>,
    #[serde(skip)]
    approvals: Option<PathBuf>,
    #[serde(skip)]
    allow_workspace_mcp: bool,
}

#[derive(Serialize)]
struct Entry {
    name: String,
    source: &'static str,
    path: PathBuf,
    workspace: Option<String>,
    /// The stack repo the entry came from.
    #[serde(skip_serializing_if = "Option::is_none")]
    repo: Option<String>,
    approval: Option<crate::external_mcp::Approval>,
}

#[derive(Clone, Copy)]
pub(crate) enum Format {
    Claude,
    Codex,
    Zed,
    Pi,
}

impl Format {
    pub(crate) fn source(self) -> &'static str {
        match self {
            Self::Claude => "Claude Code",
            Self::Codex => "Codex",
            Self::Zed => "Zed",
            Self::Pi => "Pi",
        }
    }

    fn key(self) -> &'static str {
        match self {
            Self::Claude | Self::Pi => "mcpServers",
            Self::Codex => "mcp_servers",
            Self::Zed => "context_servers",
        }
    }
}

const CONFIG_LIMIT: u64 = 8 * 1024 * 1024;

fn config(path: &Path, format: Format) -> Result<Option<Value>, &'static str> {
    let metadata = match fs::metadata(path) {
        Ok(metadata) if metadata.is_file() => metadata,
        Ok(_) => return Err("not a regular file"),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("could not access the file"),
    };
    if metadata.len() > CONFIG_LIMIT {
        return Err("file exceeds 8 MiB");
    }
    let mut text = String::new();
    File::open(path)
        .and_then(|file| file.take(CONFIG_LIMIT + 1).read_to_string(&mut text))
        .map_err(|_| "could not read the file as UTF-8")?;
    parse(&text, format).map(Some)
}

/// A config file in an SSH checkout, read through the ARMETIQ server.
/// The outer error means the machine is unreachable; the inner one is about this file.
fn ssh_config(
    root: &Path,
    file: &str,
    format: Format,
) -> Result<Result<Option<Value>, String>, String> {
    let read = match crate::remote_server::ssh_read_file(root, file, CONFIG_LIMIT + 1) {
        Ok(read) => read,
        Err(error) if error.starts_with("Could not open this file") => return Ok(Err(error)),
        Err(error) => return Err(error),
    };
    let Some((bytes, size)) = read else {
        return Ok(Ok(None));
    };
    if size > CONFIG_LIMIT {
        return Ok(Err("file exceeds 8 MiB".into()));
    }
    Ok(String::from_utf8(bytes)
        .map_err(|_| "could not read the file as UTF-8")
        .and_then(|text| parse(&text, format))
        .map(Some)
        .map_err(str::to_owned))
}

fn parse(text: &str, format: Format) -> Result<Value, &'static str> {
    if text.len() as u64 > CONFIG_LIMIT {
        return Err("file exceeds 8 MiB");
    }
    let text = text.trim_start_matches('\u{feff}');
    let value: Value = match format {
        Format::Codex => toml::from_str(text).map_err(|_| "invalid TOML")?,
        Format::Zed => {
            serde_json_lenient::from_str(text).map_err(|_| "invalid JSON with comments")?
        }
        _ => serde_json::from_str(text).map_err(|_| "invalid JSON")?,
    };
    if value.is_object() {
        Ok(value)
    } else {
        Err("expected a configuration object")
    }
}

impl Discovery {
    fn servers(&mut self, path: &Path, format: Format, config: &Value, workspace: Option<&str>) {
        let Some(servers) = config.get(format.key()) else {
            return;
        };
        let Some(servers) = servers.as_object() else {
            self.notes.push(format!(
                "{}: expected {} to contain server entries.",
                path.display(),
                format.key()
            ));
            return;
        };
        let approvals = self
            .approvals
            .as_deref()
            .filter(|_| workspace.is_none() || self.allow_workspace_mcp);
        self.entries
            .extend(servers.iter().map(|(name, config)| Entry {
                name: name.clone(),
                source: format.source(),
                path: path.into(),
                workspace: workspace.map(str::to_owned),
                repo: None,
                approval: approvals.and_then(|directory| {
                    crate::external_mcp::Approval::for_entry(
                        directory, path, workspace, format, name, config,
                    )
                }),
            }));
    }

    fn scan_config(
        &mut self,
        path: &Path,
        format: Format,
        workspace: Option<&str>,
    ) -> Option<Value> {
        match config(path, format) {
            Ok(Some(config)) => {
                self.servers(path, format, &config, workspace);
                Some(config)
            }
            Ok(None) => None,
            Err(error) => {
                self.notes.push(format!("{}: {error}.", path.display()));
                None
            }
        }
    }
}

fn local_root(path: &Path) -> Option<PathBuf> {
    fs::canonicalize(path).ok().filter(|p| p.is_dir())
}

fn contained(root: &Path, path: &Path) -> bool {
    fs::canonicalize(path).is_ok_and(|target| target.starts_with(root))
}

fn workspace_skills(
    root: &Path,
    folder: &Path,
    depth: usize,
    seen: &mut BTreeSet<PathBuf>,
    files: &mut Vec<PathBuf>,
) {
    if depth >= 16 || files.len() >= 256 {
        return;
    }
    let Ok(canonical) = fs::canonicalize(folder) else {
        return;
    };
    if !canonical.starts_with(root) || !seen.insert(canonical) {
        return;
    }
    let file = folder.join("SKILL.md");
    if contained(root, &file) && file.is_file() {
        files.push(file);
        return;
    }
    let Ok(entries) = fs::read_dir(folder) else {
        return;
    };
    for entry in entries.flatten().take(1024) {
        let name = entry.file_name();
        if !name.to_string_lossy().starts_with('.')
            && name != "node_modules"
            && entry.file_type().is_ok_and(|kind| kind.is_dir())
        {
            workspace_skills(root, &entry.path(), depth + 1, seen, files);
        }
    }
}

const PROJECT_MCP: [(&str, Format); 8] = [
    (".mcp.json", Format::Claude),
    (".claude/.mcp.json", Format::Claude),
    (".claude/mcp.json", Format::Claude),
    (".claude/settings.json", Format::Claude),
    (".claude/settings.local.json", Format::Claude),
    (".codex/config.toml", Format::Codex),
    (".zed/settings.json", Format::Zed),
    (".pi/mcp.json", Format::Pi),
];

/// Project MCP configs in an SSH checkout. The server keeps reads inside the checkout.
fn scan_ssh(discovery: &mut Discovery, label: &str, root: &Path) {
    for (file, format) in PROJECT_MCP {
        let path = root.join(file.replace('/', "\\"));
        match ssh_config(root, file, format) {
            Ok(Ok(Some(config))) => discovery.servers(&path, format, &config, Some(label)),
            Ok(Ok(None)) => {}
            Ok(Err(error)) => discovery.notes.push(format!("{label}: {file}: {error}.")),
            // An unreachable machine fails every file the same way; report it once.
            Err(error) => {
                discovery
                    .notes
                    .push(format!("{label}: could not reach the SSH machine: {error}"));
                return;
            }
        }
    }
}

pub(crate) const PROJECT_SKILL_DIRS: [(&str, &str); 2] =
    [(".pi/skills", "Pi"), (".agents/skills", "Agent Skills")];

pub(crate) fn skill_files(root: &Path, dir: &str) -> Vec<PathBuf> {
    let mut files = Vec::new();
    let directory = root.join(dir);
    if dir == ".pi/skills"
        && contained(root, &directory)
        && let Ok(entries) = fs::read_dir(&directory)
    {
        files.extend(
            entries
                .flatten()
                .take(256)
                .map(|entry| entry.path())
                .filter(|path| {
                    path.extension().is_some_and(|ext| ext == "md")
                        && path.file_name().is_some_and(|name| {
                            name != "SKILL.md" && !name.to_string_lossy().starts_with('.')
                        })
                        && contained(root, path)
                        && path.is_file()
                }),
        );
    }
    workspace_skills(root, &directory, 0, &mut BTreeSet::new(), &mut files);
    files
}

fn scan_workspaces(
    discovery: &mut Discovery,
    workspaces: Vec<(String, Option<PathBuf>)>,
    skills: bool,
    claude: Option<(&Path, &Value)>,
) {
    if workspaces.is_empty() {
        discovery
            .notes
            .push("Open a workspace to check its project files.".into());
    }
    for (label, path) in workspaces {
        let Some(path) = path else {
            discovery
                .notes
                .push(format!("{label}: remote workspace not scanned."));
            continue;
        };
        if !skills && crate::remote_server::ssh_location(&path).is_some() {
            scan_ssh(discovery, &label, &path);
            continue;
        }
        let Some(root) = local_root(&path) else {
            discovery
                .notes
                .push(format!("{label}: checkout could not be opened."));
            continue;
        };
        if skills {
            for (dir, source) in [
                (".pi/skills", "Pi"),
                (".agents/skills", "Agent Skills"),
                (".claude/skills", "Claude Code"),
                (".codex/skills", "Codex"),
                (".zed/skills", "Zed"),
            ] {
                let files = skill_files(&root, dir);
                discovery
                    .entries
                    .extend(files.into_iter().map(|file| Entry {
                        name: crate::tool_settings::name(&file),
                        source,
                        path: file.strip_prefix(&root).unwrap_or(&file).into(),
                        workspace: Some(label.clone()),
                        repo: None,
                        approval: None,
                    }));
            }
        } else {
            for (file, format) in PROJECT_MCP {
                let file = root.join(file);
                if contained(&root, &file) {
                    discovery.scan_config(&file, format, Some(&label));
                }
            }
            if let Some((file, config)) = claude
                && let Some(projects) = config.get("projects").and_then(Value::as_object)
            {
                for (checkout, project) in projects {
                    let checkout = Path::new(checkout);
                    if checkout.is_absolute()
                        && (checkout == path
                            || (cfg!(windows)
                                && checkout
                                    .to_string_lossy()
                                    .replace('\\', "/")
                                    .eq_ignore_ascii_case(
                                        &path.to_string_lossy().replace('\\', "/"),
                                    )))
                    {
                        discovery.servers(file, Format::Claude, project, Some(&label));
                    }
                }
            }
        }
    }
}

fn scan_mcp(
    discovery: &mut Discovery,
    app: &AppHandle,
    workspaces: Vec<(String, Option<PathBuf>)>,
) {
    let Ok(home) = app.path().home_dir() else {
        discovery
            .notes
            .push("Could not locate the home folder.".into());
        scan_workspaces(discovery, workspaces, false, None);
        return;
    };
    let claude_home = std::env::var_os("CLAUDE_CONFIG_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".claude"));
    let claude_file = if claude_home == home.join(".claude") {
        home.join(".claude.json")
    } else {
        claude_home.join(".claude.json")
    };
    let claude = discovery.scan_config(&claude_file, Format::Claude, None);
    for file in [".mcp.json", "mcp.json", "settings.json"] {
        discovery.scan_config(&claude_home.join(file), Format::Claude, None);
    }
    let codex = std::env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".codex"));
    discovery.scan_config(&codex.join("config.toml"), Format::Codex, None);
    let mut zed = BTreeSet::from([
        home.join(".zed/settings.json"),
        home.join(".config/zed/settings.json"),
    ]);
    if let Ok(config) = app.path().config_dir() {
        zed.insert(config.join("Zed/settings.json"));
    }
    if let Some(config) = std::env::var_os("XDG_CONFIG_HOME") {
        zed.insert(PathBuf::from(config).join("zed/settings.json"));
    }
    for path in zed {
        discovery.scan_config(&path, Format::Zed, None);
    }
    scan_workspaces(
        discovery,
        workspaces,
        false,
        claude.as_ref().map(|value| (claude_file.as_path(), value)),
    );
}

impl Discovery {
    fn mcp(app: &AppHandle, allow_workspace_mcp: bool) -> Self {
        Self {
            approvals: crate::external_mcp::approval_dir(app).ok(),
            allow_workspace_mcp,
            ..Self::default()
        }
    }

    fn scan_checkout(app: &AppHandle, cwd: Option<&Path>) -> Self {
        let mut discovery = Self::mcp(app, cwd.is_some());
        let workspaces = cwd
            .map(|path| vec![(path.display().to_string(), Some(path.to_owned()))])
            .unwrap_or_default();
        scan_mcp(&mut discovery, app, workspaces);
        discovery
    }
}

pub(crate) fn external_mcp(app: &AppHandle, cwd: Option<&Path>) -> crate::external_mcp::Imports {
    let mut imports = crate::external_mcp::Imports::default();
    for entry in Discovery::scan_checkout(app, cwd).entries {
        if let Some(approval) = entry.approval.filter(|a| a.allowed) {
            imports.add(entry.name, approval.config, entry.workspace.is_some());
        }
    }
    imports
}

pub(crate) fn has_mcp_entry(app: &AppHandle, cwd: Option<&Path>, id: &str) -> bool {
    Discovery::scan_checkout(app, cwd)
        .entries
        .into_iter()
        .any(|entry| {
            entry.workspace.is_some() == cwd.is_some()
                && entry.approval.is_some_and(|approval| approval.id == id)
        })
}

#[tauri::command]
pub async fn discover_resources(
    app: AppHandle,
    host: State<'_, crate::Host>,
    skills: bool,
    include_remote: Option<bool>,
) -> Result<Discovery, String> {
    let workspace = host.lock()?.workspace.clone();
    crate::run_blocking(move || {
        let mut discovery = if skills {
            Discovery::default()
        } else {
            Discovery::mcp(&app, workspace.is_some())
        };
        if let Some(workspace) = workspace
            .as_ref()
            .filter(|w| skills && w.stack_name.is_some())
        {
            let trust = crate::external_mcp::trust_dir(&app)?;
            let members = crate::stack::worker_skill_repos(
                &workspace.main_root,
                &crate::stack::manifest(workspace),
            )?;
            for (scope, member) in members {
                if !include_remote.unwrap_or(false) && crate::stack::remote_member(&member) {
                    discovery.notes.push(format!(
                        "{}: choose Scan to check this remote repository.",
                        scope.label
                    ));
                    continue;
                }
                match crate::stack::project_skill_paths(&member, &trust) {
                    Ok(paths) => {
                        discovery
                            .entries
                            .extend(paths.into_iter().map(|(path, source)| Entry {
                                name: crate::tool_settings::name(&path),
                                source,
                                path,
                                workspace: Some(scope.label.clone()),
                                repo: None,
                                approval: None,
                            }));
                    }
                    Err(error) => discovery.notes.push(format!("{}: {error}", scope.label)),
                }
            }
            discovery.entries.sort_by(|a, b| {
                (&a.workspace, &a.name, &a.path).cmp(&(&b.workspace, &b.name, &b.path))
            });
            return Ok(discovery);
        }
        let mut repos = std::collections::BTreeMap::new();
        let workspaces = match workspace {
            // Scan the same folders stack workers load MCP settings from, so approvals match.
            Some(workspace) if workspace.stack_name.is_some() => {
                crate::stack::mcp_members(&workspace, &crate::external_mcp::trust_dir(&app)?)?
                    .into_iter()
                    .map(|(repo, root)| {
                        let label = root
                            .as_ref()
                            .map_or_else(|| repo.clone(), |root| root.display().to_string());
                        repos.insert(label.clone(), repo);
                        (label, root)
                    })
                    .collect()
            }
            Some(workspace) => vec![(workspace.root.display().to_string(), Some(workspace.root))],
            None => Vec::new(),
        };
        if skills {
            scan_workspaces(&mut discovery, workspaces, true, None);
        } else {
            scan_mcp(&mut discovery, &app, workspaces);
        }
        for entry in &mut discovery.entries {
            entry.repo = entry.workspace.as_ref().and_then(|w| repos.get(w).cloned());
        }
        discovery.entries.sort_by(|a, b| {
            (&a.workspace, &a.name, &a.path).cmp(&(&b.workspace, &b.name, &b.path))
        });
        Ok(discovery)
    })
    .await
}
