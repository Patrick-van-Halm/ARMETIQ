use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager, State};

const SKILLS: &str = "skill-settings.json";
pub(crate) const STACK_SKILLS: &str = "stack-skills.json";
const MAX_CONFIG: usize = 1024 * 1024;
pub(crate) static EDIT: Mutex<()> = Mutex::new(());

#[derive(Default, Deserialize, Serialize)]
struct Preferences {
    added: BTreeSet<PathBuf>,
    global: BTreeMap<PathBuf, bool>,
    overrides: BTreeMap<String, BTreeMap<PathBuf, bool>>,
    #[serde(default)]
    project_skills: BTreeSet<String>,
}

#[derive(Serialize)]
pub struct Scope {
    pub id: String,
    pub label: String,
    /// True when the scope belongs to the open workspace.
    pub current: bool,
    pub inherits: Option<String>,
}

#[derive(Serialize)]
struct Skill {
    path: PathBuf,
    name: String,
    added: bool,
    builtin: bool,
    enabled: bool,
}

#[derive(Serialize)]
pub struct Skills {
    skills: Vec<Skill>,
    scopes: Vec<Scope>,
    overrides: BTreeMap<String, BTreeMap<PathBuf, bool>>,
    project_skills: BTreeSet<String>,
}

fn read(path: &Path) -> Result<Option<String>, String> {
    let file = match fs::File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("Could not open {}: {error}", path.display())),
    };
    let mut text = String::new();
    file.take((MAX_CONFIG + 1) as u64)
        .read_to_string(&mut text)
        .map_err(|error| format!("Could not read {}: {error}", path.display()))?;
    if text.len() > MAX_CONFIG {
        return Err(format!("{} exceeds 1 MiB.", path.display()));
    }
    Ok(Some(text))
}

fn write(path: &Path, text: &str) -> Result<(), String> {
    if text.len() > MAX_CONFIG {
        return Err("Settings exceed 1 MiB.".into());
    }
    let dir = path.parent().ok_or("Settings directory is unavailable.")?;
    let save = || -> io::Result<()> {
        fs::create_dir_all(dir)?;
        let mut file = tempfile::NamedTempFile::new_in(dir)?;
        file.write_all(text.as_bytes())?;
        file.as_file().sync_all()?;
        file.persist(path)?;
        Ok(())
    };
    save().map_err(|error| format!("Could not save {}: {error}", path.display()))
}

fn preferences(data: &Path) -> Result<Preferences, String> {
    read(&data.join(SKILLS))?.map_or_else(
        || Ok(Preferences::default()),
        |text| serde_json::from_str(&text).map_err(|e| format!("Invalid skill settings: {e}")),
    )
}

fn home(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .home_dir()
        .map_err(|e| format!("Could not find your home folder: {e}"))
}

fn agent_dir(home: &Path) -> PathBuf {
    match std::env::var_os("PI_CODING_AGENT_DIR").filter(|value| !value.is_empty()) {
        Some(dir) => {
            let path = PathBuf::from(dir);
            if let Ok(rest) = path.strip_prefix("~") {
                home.join(rest)
            } else {
                path
            }
        }
        None => home.join(".pi").join("agent"),
    }
}

fn collect(
    dir: &Path,
    depth: usize,
    pi_dir: bool,
    seen: &mut BTreeSet<PathBuf>,
    files: &mut BTreeSet<PathBuf>,
) {
    if depth > 32 || !fs::canonicalize(dir).is_ok_and(|path| seen.insert(path)) {
        return;
    }
    let skill = dir.join("SKILL.md");
    if skill.is_file() {
        files.insert(skill);
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        if name.to_string_lossy().starts_with('.') || name == "node_modules" {
            continue;
        }
        let path = entry.path();
        if path.is_dir() {
            collect(&path, depth + 1, pi_dir, seen, files);
        } else if path.is_file()
            && path.extension().is_some_and(|ext| ext == "md")
            && ((depth == 0) == pi_dir)
        {
            files.insert(path);
        }
    }
}

fn inventory(home: &Path, data: &Path, prefs: &Preferences) -> BTreeSet<PathBuf> {
    let mut files = prefs.added.clone();
    for (root, pi_dir) in [
        (crate::builtin_skills::dir(data), false),
        (agent_dir(home).join("skills"), true),
        (home.join(".agents").join("skills"), false),
    ] {
        collect(&root, 0, pi_dir, &mut BTreeSet::new(), &mut files);
    }
    files
}

pub fn name(path: &Path) -> String {
    let component = if path.file_name().is_some_and(|file| file == "SKILL.md") {
        path.parent().and_then(Path::file_name)
    } else {
        path.file_stem()
    };
    component.unwrap_or_default().to_string_lossy().into_owned()
}

pub fn local_scope(main: &Path) -> String {
    format!("local:{}", main.display())
}

pub fn stack_scope(id: &str, index: usize) -> String {
    format!("stack:{id}:{index}")
}

pub(crate) fn stack_scopes_have_settings(
    data: &Path,
    id: &str,
    indices: impl Iterator<Item = usize>,
) -> Result<bool, String> {
    let prefs = preferences(data)?;
    Ok(indices.map(|index| stack_scope(id, index)).any(|scope| {
        prefs.overrides.contains_key(&scope) || prefs.project_skills.contains(&scope)
    }))
}

fn enabled(prefs: &Preferences, scope: &str, inherits: Option<&str>, path: &Path) -> bool {
    prefs
        .overrides
        .get(scope)
        .and_then(|entries| entries.get(path))
        .or_else(|| inherits.and_then(|scope| prefs.overrides.get(scope)?.get(path)))
        .or_else(|| prefs.global.get(path))
        .copied()
        .unwrap_or(true)
}

pub fn apply_skills(
    app: &AppHandle,
    command: &mut std::process::Command,
    main: &Path,
    stack_manifest: Option<&Path>,
    scratch: &Path,
) -> Result<(), String> {
    let data = crate::app_data(app)?;
    crate::builtin_skills::install(&data)?;
    let prefs = preferences(&data)?;
    let home = home(app)?;
    // Pi does not discover ARMETIQ's own skills, so they are always passed by path.
    let builtin = crate::builtin_skills::dir(&data);
    let explicit_path = |path: &Path| prefs.added.contains(path) || path.starts_with(&builtin);
    if let Some(manifest) = stack_manifest {
        let repos = crate::stack::worker_skill_repos(main, manifest)?;
        let files = inventory(&home, &data, &prefs);
        let trust = data.join("ssh");
        #[derive(Serialize)]
        struct StackSkill {
            name: String,
            path: PathBuf,
            #[serde(skip_serializing_if = "Vec::is_empty")]
            share_with: Vec<usize>,
        }
        let mut per_member: Vec<Vec<_>> = repos
            .iter()
            .map(|(scope, member)| {
                let mut selected = BTreeSet::new();
                if prefs.project_skills.contains(&scope.id) {
                    selected.extend(
                        crate::stack::project_skill_paths(member, &trust)?
                            .into_iter()
                            .map(|(path, _)| path),
                    );
                }
                selected.extend(files.iter().filter(|path| path.is_file()).cloned());
                Ok(selected
                    .into_iter()
                    .map(|path| StackSkill {
                        name: name(&path),
                        path,
                        share_with: Vec::new(),
                    })
                    .collect())
            })
            .collect::<Result<_, String>>()?;
        // Check presence before filtering: a disabled copy is not a missing skill.
        let installed: Vec<BTreeSet<_>> = per_member
            .iter()
            .map(|skills| skills.iter().map(|skill| skill.name.clone()).collect())
            .collect();
        for (skills, (scope, _)) in per_member.iter_mut().zip(&repos) {
            skills
                .retain(|skill| enabled(&prefs, &scope.id, scope.inherits.as_deref(), &skill.path));
            for skill in skills
                .iter_mut()
                .filter(|skill| !files.contains(&skill.path))
            {
                for (index, (target, _)) in repos.iter().enumerate() {
                    if !installed[index].contains(&skill.name)
                        && enabled(&prefs, &target.id, target.inherits.as_deref(), &skill.path)
                    {
                        skill.share_with.push(index);
                    }
                }
            }
        }
        let file = scratch.join(STACK_SKILLS);
        let bytes =
            serde_json::to_vec(&per_member).map_err(|_| "Could not encode stack skills.")?;
        fs::write(&file, bytes).map_err(|e| format!("Could not prepare stack skills: {e}"))?;
        command.env("ARMETIQ_STACK_SKILLS", file);
    } else {
        let scope = local_scope(main);
        let overrides = prefs.overrides.get(&scope);
        let files = inventory(&home, &data, &prefs);
        // Pi's CLI can opt out of discovery, but cannot exclude individual discovered paths.
        let filtered = files
            .iter()
            .any(|path| !explicit_path(path) && !enabled(&prefs, &scope, None, path));
        if filtered {
            command.arg("--no-skills");
        }
        for path in files {
            let explicit = overrides.and_then(|entries| entries.get(&path)) == Some(&true);
            if (filtered || explicit || explicit_path(&path))
                && enabled(&prefs, &scope, None, &path)
                && path.is_file()
            {
                command.arg("--skill").arg(path);
            }
        }
    }
    Ok(())
}

fn scopes(data: &Path, host: &crate::Host) -> Result<Vec<Scope>, String> {
    let mut scopes = Vec::new();
    let workspace = host.lock()?.workspace.clone();
    let mut current = BTreeSet::new();
    if let Some(workspace) = &workspace {
        if workspace.stack_name.is_none() {
            scopes.push(Scope {
                id: local_scope(&workspace.main_root),
                label: workspace.main_root.display().to_string(),
                current: true,
                inherits: None,
            });
        } else {
            current.extend(crate::stack::current_skill_scopes(workspace)?);
        }
    }
    scopes.extend(
        crate::stack::skill_scopes(data)?
            .into_iter()
            .map(|scope| Scope {
                current: current.contains(&scope.id),
                ..scope
            }),
    );
    Ok(scopes)
}

#[tauri::command]
pub fn skill_settings(app: AppHandle, host: State<'_, crate::Host>) -> Result<Skills, String> {
    let data = crate::app_data(&app)?;
    crate::builtin_skills::install(&data)?;
    let prefs = preferences(&data)?;
    let builtin = crate::builtin_skills::dir(&data);
    let mut skills: Vec<_> = inventory(&home(&app)?, &data, &prefs)
        .into_iter()
        .map(|path| Skill {
            name: name(&path),
            added: prefs.added.contains(&path),
            builtin: path.starts_with(&builtin),
            enabled: prefs.global.get(&path).copied().unwrap_or(true),
            path,
        })
        .collect();
    skills.sort_by(|a, b| a.name.cmp(&b.name).then(a.path.cmp(&b.path)));
    Ok(Skills {
        skills,
        scopes: scopes(&data, &host)?,
        overrides: prefs.overrides,
        project_skills: prefs.project_skills,
    })
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum SkillEdit {
    Add {
        path: PathBuf,
    },
    Remove {
        path: PathBuf,
    },
    Toggle {
        path: PathBuf,
        scope: Option<String>,
        enabled: Option<bool>,
    },
    ProjectSkills {
        scope: String,
        allowed: bool,
    },
}

#[tauri::command]
pub fn edit_skill_settings(
    app: AppHandle,
    host: State<'_, crate::Host>,
    edit: SkillEdit,
) -> Result<Skills, String> {
    let _edit = EDIT.lock().map_err(|_| "Settings are unavailable.")?;
    let data = crate::app_data(&app)?;
    let mut prefs = preferences(&data)?;
    match edit {
        SkillEdit::ProjectSkills { scope, allowed } => {
            if !scope.starts_with("stack:")
                || !scopes(&data, &host)?
                    .iter()
                    .any(|entry| entry.current && entry.id == scope)
            {
                return Err("The stack repository is no longer available.".into());
            }
            if allowed {
                prefs.project_skills.insert(scope);
            } else {
                prefs.project_skills.remove(&scope);
            }
        }
        SkillEdit::Add { path } => {
            let path = path.join("SKILL.md");
            if !path.is_absolute() || !path.is_file() {
                return Err("Choose a skill folder containing SKILL.md.".into());
            }
            let canonical =
                fs::canonicalize(&path).map_err(|e| format!("Could not open skill file: {e}"))?;
            if !inventory(&home(&app)?, &data, &prefs)
                .iter()
                .any(|existing| fs::canonicalize(existing).is_ok_and(|p| p == canonical))
            {
                prefs.added.insert(path);
            }
        }
        SkillEdit::Remove { path } => {
            if prefs.added.remove(&path) {
                prefs.global.remove(&path);
                prefs.overrides.retain(|_, entries| {
                    entries.remove(&path);
                    !entries.is_empty()
                });
            }
        }
        SkillEdit::Toggle {
            path,
            scope,
            enabled,
        } => {
            if !inventory(&home(&app)?, &data, &prefs).contains(&path) {
                return Err(
                    "This skill is no longer available. Reopen Settings and try again.".into(),
                );
            }
            if let Some(scope) = scope {
                if !scopes(&data, &host)?.iter().any(|item| item.id == scope) {
                    return Err("This workspace is no longer available.".into());
                }
                let entries = prefs.overrides.entry(scope.clone()).or_default();
                if let Some(enabled) = enabled {
                    entries.insert(path, enabled);
                } else {
                    entries.remove(&path);
                }
                if entries.is_empty() {
                    prefs.overrides.remove(&scope);
                }
            } else if enabled == Some(false) {
                prefs.global.insert(path, false);
            } else {
                prefs.global.remove(&path);
            }
        }
    }
    let text = serde_json::to_string_pretty(&prefs)
        .map_err(|e| format!("Could not encode skill settings: {e}"))?;
    write(&data.join(SKILLS), &text)?;
    crate::session_pool::reset(&app);
    skill_settings(app, host)
}

/// Servers in ARMETIQ's `mcp.json`, including disabled entries that shadow imports.
pub(crate) fn user_mcp_servers(app: &AppHandle) -> Result<Vec<(String, Value)>, String> {
    let Some(text) = read(&agent_dir(&home(app)?).join("mcp.json"))? else {
        return Ok(Vec::new());
    };
    let config: Value =
        serde_json::from_str(&text).map_err(|e| format!("Invalid MCP JSON: {e}"))?;
    Ok(config["mcpServers"]
        .as_object()
        .into_iter()
        .flatten()
        .map(|(name, server)| (name.clone(), server.clone()))
        .collect())
}

#[tauri::command]
pub fn mcp_settings(app: AppHandle) -> Result<Option<String>, String> {
    read(&agent_dir(&home(&app)?).join("mcp.json"))
}

#[tauri::command]
pub fn save_mcp_settings(
    app: AppHandle,
    original: Option<String>,
    config: String,
) -> Result<(), String> {
    let _edit = EDIT.lock().map_err(|_| "Settings are unavailable.")?;
    let path = agent_dir(&home(&app)?).join("mcp.json");
    if read(&path)? != original {
        return Err("MCP settings changed outside ARMETIQ. Reload them before saving.".into());
    }
    if config.len() > MAX_CONFIG {
        return Err("MCP settings exceed 1 MiB.".into());
    }
    let value: Value =
        serde_json::from_str(&config).map_err(|e| format!("Invalid MCP JSON: {e}"))?;
    let root = value
        .as_object()
        .ok_or("MCP configuration must be a JSON object.")?;
    if let Some(servers) = root.get("mcpServers") {
        let servers = servers
            .as_object()
            .ok_or("mcpServers must be a JSON object.")?;
        let mut names = BTreeSet::new();
        for (name, server) in servers {
            if name.eq_ignore_ascii_case("armetiq") {
                return Err("The name armetiq is reserved for the built-in MCP server.".into());
            }
            if name.is_empty()
                || !name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
            {
                return Err(
                    "Server names may contain only letters, numbers, underscores, and hyphens."
                        .into(),
                );
            }
            if !names.insert(name.replace('-', "_")) {
                return Err(format!(
                    "MCP server name conflicts with another entry: {name}."
                ));
            }
            let server = server
                .as_object()
                .ok_or_else(|| format!("MCP server {name} must be a JSON object."))?;
            let command = server.get("command");
            let url = server.get("url");
            if command.is_some() == url.is_some()
                || !command
                    .or(url)
                    .and_then(Value::as_str)
                    .is_some_and(|s| !s.trim().is_empty())
            {
                return Err(format!(
                    "MCP server {name} needs either a command or a URL."
                ));
            }
            if server
                .get("enabled")
                .is_some_and(|value| !value.is_boolean())
            {
                return Err(format!(
                    "The enabled setting for {name} must be true or false."
                ));
            }
            if server
                .get(crate::remote_server::MCP_RUNS_ON)
                .is_some_and(|value| !matches!(value.as_str(), Some("local" | "remote")))
            {
                return Err(format!(
                    "{} for {name} must be \"local\" or \"remote\".",
                    crate::remote_server::MCP_RUNS_ON
                ));
            }
        }
    }
    write(&path, &config)?;
    crate::session_pool::reset(&app);
    Ok(())
}
