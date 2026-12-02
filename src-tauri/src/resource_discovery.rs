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
}

#[derive(Serialize)]
struct Entry {
    name: String,
    source: &'static str,
    path: PathBuf,
    workspace: Option<String>,
}

#[derive(Clone, Copy)]
enum Format {
    Claude,
    Codex,
    Zed,
    Pi,
}

impl Format {
    fn source(self) -> &'static str {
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

fn config(path: &Path, format: Format) -> Result<Option<Value>, &'static str> {
    let metadata = match fs::metadata(path) {
        Ok(metadata) if metadata.is_file() => metadata,
        Ok(_) => return Err("not a regular file"),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("could not access the file"),
    };
    const LIMIT: u64 = 8 * 1024 * 1024;
    if metadata.len() > LIMIT {
        return Err("file exceeds 8 MiB");
    }
    let mut text = String::new();
    File::open(path)
        .and_then(|file| file.take(LIMIT + 1).read_to_string(&mut text))
        .map_err(|_| "could not read the file as UTF-8")?;
    if text.len() as u64 > LIMIT {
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
        Ok(Some(value))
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
        self.entries.extend(servers.keys().map(|name| Entry {
            name: name.clone(),
            source: format.source(),
            path: path.into(),
            workspace: workspace.map(str::to_owned),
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
                let mut files = Vec::new();
                let directory = root.join(dir);
                if dir == ".pi/skills"
                    && contained(&root, &directory)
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
                                        name != "SKILL.md"
                                            && !name.to_string_lossy().starts_with('.')
                                    })
                                    && contained(&root, path)
                                    && path.is_file()
                            }),
                    );
                }
                workspace_skills(&root, &directory, 0, &mut BTreeSet::new(), &mut files);
                discovery
                    .entries
                    .extend(files.into_iter().map(|file| Entry {
                        name: crate::tool_settings::name(&file),
                        source,
                        path: file.strip_prefix(&root).unwrap_or(&file).into(),
                        workspace: Some(label.clone()),
                    }));
            }
        } else {
            for (file, format) in [
                (".mcp.json", Format::Claude),
                (".claude/.mcp.json", Format::Claude),
                (".claude/mcp.json", Format::Claude),
                (".claude/settings.json", Format::Claude),
                (".claude/settings.local.json", Format::Claude),
                (".codex/config.toml", Format::Codex),
                (".zed/settings.json", Format::Zed),
                (".pi/mcp.json", Format::Pi),
            ] {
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

#[tauri::command]
pub async fn discover_resources(
    app: AppHandle,
    host: State<'_, crate::Host>,
    skills: bool,
) -> Result<Discovery, String> {
    let workspace = host.lock()?.workspace.clone();
    crate::run_blocking(move || {
        let mut discovery = Discovery::default();
        let workspaces = match workspace {
            Some(workspace) if workspace.stack_name.is_some() => {
                crate::stack::discovery_workspaces(&workspace)?
            }
            Some(workspace) => vec![(workspace.root.display().to_string(), Some(workspace.root))],
            None => Vec::new(),
        };
        let home = app
            .path()
            .home_dir()
            .map_err(|_| "Could not locate the home folder.")?;
        let claude_home = std::env::var_os("CLAUDE_CONFIG_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".claude"));
        let claude_file = if claude_home == home.join(".claude") {
            home.join(".claude.json")
        } else {
            claude_home.join(".claude.json")
        };
        let claude = if skills {
            None
        } else {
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
            claude
        };
        scan_workspaces(
            &mut discovery,
            workspaces,
            skills,
            claude.as_ref().map(|value| (claude_file.as_path(), value)),
        );
        discovery.entries.sort_by(|a, b| {
            (&a.workspace, &a.name, &a.path).cmp(&(&b.workspace, &b.name, &b.path))
        });
        Ok(discovery)
    })
    .await
}
