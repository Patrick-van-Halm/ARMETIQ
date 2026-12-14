use std::{
    collections::BTreeMap,
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
    process::Command,
};

use serde::Serialize;
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager, State};

use crate::resource_discovery::Format;

type Servers = BTreeMap<String, (String, Value)>;

#[derive(Default, Serialize)]
pub(crate) struct Imports {
    user: Servers,
    workspace: Servers,
}

impl Imports {
    pub(crate) fn add(&mut self, name: String, config: Value, workspace: bool) {
        let target = if workspace {
            &mut self.workspace
        } else {
            &mut self.user
        };
        target.insert(name.replace('-', "_"), (name, config));
    }

    pub(crate) fn write_local(mut self, app: &AppHandle, config: &Path) -> Result<bool, String> {
        for (name, server) in crate::tool_settings::user_mcp_servers(app)? {
            let key = name.replace('-', "_");
            // Explicit global settings win over discovered servers with the same tool prefix.
            self.workspace.remove(&key);
            if server.get("enabled").and_then(Value::as_bool) == Some(false) {
                self.user.remove(&key);
            } else {
                self.user.insert(key, (name, server));
            }
        }
        if self.user.is_empty() && self.workspace.is_empty() {
            return Ok(false);
        }
        let json =
            serde_json::to_vec(&self).map_err(|_| "Could not encode external MCP settings.")?;
        fs::write(config, json)
            .map_err(|error| format!("Could not prepare external MCP settings: {error}"))?;
        Ok(true)
    }
}

#[derive(Serialize)]
pub(crate) struct Approval {
    pub(crate) id: String,
    pub(crate) allowed: bool,
    #[serde(skip)]
    pub(crate) config: Value,
}

impl Approval {
    pub(crate) fn for_entry(
        directory: &Path,
        path: &Path,
        workspace: Option<&str>,
        format: Format,
        name: &str,
        server: &Value,
    ) -> Option<Self> {
        if matches!(format, Format::Pi)
            || server.get("enabled").and_then(Value::as_bool) == Some(false)
            || name.is_empty()
            || !name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        {
            return None;
        }
        let config = convert(format, server)?;
        // Bind consent to both the source and the actual connection definition.
        let identity =
            serde_json::to_vec(&(path, workspace, format.source(), name, &config)).ok()?;
        let id = format!("{:x}", Sha256::digest(identity));
        let allowed = directory.join(&id).is_file();
        Some(Self {
            id,
            allowed,
            config,
        })
    }
}

fn literal(value: &str) -> String {
    // Pi treats dollar references and an initial bang as executable configuration.
    let escaped = value.replace('$', "$$");
    if escaped.starts_with('!') {
        format!("${escaped}")
    } else {
        escaped
    }
}

fn string_map(value: &Value) -> Option<Map<String, Value>> {
    value
        .as_object()?
        .iter()
        .map(|(key, value)| Some((key.clone(), Value::String(literal(value.as_str()?)))))
        .collect()
}

fn convert(format: Format, server: &Value) -> Option<Value> {
    let source = server.as_object()?;
    if source
        .get("enabled")
        .is_some_and(|value| !value.is_boolean())
        || source.get("type").is_some_and(|value| {
            !matches!(value.as_str(), Some("stdio" | "http" | "streamable-http"))
        })
        || source.get("auth").is_some()
        || source.get("oauth").is_some()
    {
        return None;
    }
    if matches!(format, Format::Codex)
        && [
            "enabled_tools",
            "disabled_tools",
            "env_vars",
            "scopes",
            "oauth_resource",
        ]
        .iter()
        .any(|key| source.contains_key(*key))
    {
        // Do not discard restrictions or run with different authorization.
        return None;
    }
    let mut config = Map::new();
    match (source.get("command"), source.get("url")) {
        (Some(command), None) if !command.as_str()?.trim().is_empty() => {
            config.insert("command".into(), command.clone());
            if let Some(args) = source.get("args") {
                if !args.as_array()?.iter().all(Value::is_string) {
                    return None;
                }
                config.insert("args".into(), args.clone());
            }
            if let Some(cwd) = source.get("cwd") {
                config.insert("cwd".into(), Value::String(cwd.as_str()?.into()));
            }
            if let Some(env) = source.get("env") {
                config.insert("env".into(), Value::Object(string_map(env)?));
            }
        }
        (None, Some(url))
            if url.as_str()?.starts_with("http://") || url.as_str()?.starts_with("https://") =>
        {
            config.insert("url".into(), url.clone());
            let mut headers = Map::new();
            if matches!(format, Format::Codex) {
                if let Some(value) = source.get("http_headers") {
                    headers = string_map(value)?;
                }
                if let Some(value) = source.get("env_http_headers") {
                    for (key, env) in value.as_object()? {
                        headers.insert(key.clone(), Value::String(env_reference(env)?));
                    }
                }
                if let Some(value) = source.get("bearer_token_env_var") {
                    headers.insert(
                        "Authorization".into(),
                        Value::String(format!("Bearer {}", env_reference(value)?)),
                    );
                }
            } else if let Some(value) = source.get("headers") {
                headers = string_map(value)?;
            }
            if !headers.is_empty() {
                config.insert("headers".into(), Value::Object(headers));
            }
        }
        _ => return None,
    }
    Some(Value::Object(config))
}

fn env_reference(value: &Value) -> Option<String> {
    let name = value.as_str()?;
    let mut bytes = name.bytes();
    if !bytes
        .next()
        .is_some_and(|b| b.is_ascii_alphabetic() || b == b'_')
        || !bytes.all(|b| b.is_ascii_alphanumeric() || b == b'_')
    {
        return None;
    }
    Some(format!("${{{name}}}"))
}

pub(crate) fn approval_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let data = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?;
    Ok(data.join("external-mcp-server-approvals"))
}

pub(crate) fn trust_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let data = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?;
    Ok(data.join("ssh"))
}

#[tauri::command]
pub(crate) async fn set_external_mcp_approval(
    app: AppHandle,
    host: State<'_, crate::Host>,
    id: String,
    workspace: bool,
    allowed: bool,
) -> Result<(), String> {
    let host = host.inner().clone();
    crate::run_blocking(move || set_approval(app, &host, &id, workspace, allowed)).await
}

fn set_approval(
    app: AppHandle,
    host: &crate::Host,
    id: &str,
    workspace: bool,
    allowed: bool,
) -> Result<(), String> {
    let current = host.lock()?.workspace.clone();
    // In a stack, the entry may come from any member checkout.
    let cwds = match (workspace, current) {
        (false, _) => vec![None],
        (true, None) => return Err("Open a workspace first.".into()),
        (true, Some(current)) if current.stack_name.is_some() => {
            crate::stack::mcp_members(&current, &trust_dir(&app)?)?
                .into_iter()
                .filter_map(|(_, root)| root.map(Some))
                .collect()
        }
        (true, Some(current)) => vec![Some(current.root)],
    };
    if !cwds
        .iter()
        .any(|cwd| crate::resource_discovery::has_mcp_entry(&app, cwd.as_deref(), id))
    {
        return Err("The MCP entry changed or is no longer available. Scan again.".into());
    }
    let directory = approval_dir(&app)?;
    let path = directory.join(id);
    if allowed {
        fs::create_dir_all(directory).and_then(|()| fs::write(&path, ""))
    } else {
        match fs::remove_file(&path) {
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
            result => result,
        }
    }
    .map_err(|error| format!("Could not update MCP approval: {error}"))?;
    // Do not let a new session claim a process launched under the old approval.
    let stale = host.lock()?.spare.take();
    tauri::async_runtime::spawn_blocking(move || {
        crate::session_pool::discard(stale);
        crate::session_pool::refill(&app);
    });
    Ok(())
}

pub(crate) fn apply(
    app: &AppHandle,
    cwd: &Path,
    scratch: &Path,
    cmd: &mut Command,
) -> Result<(), String> {
    let imports = crate::resource_discovery::external_mcp(app, Some(cwd));
    if crate::remote_server::is_remote(cwd) {
        let config = scratch.join("remote-mcp.json");
        write_remote(app, imports, &config)?;
        cmd.env(crate::remote_server::MCP_SERVERS_ENV, config);
    } else {
        let config = scratch.join("external-mcp.json");
        if !imports.write_local(app, &config)? {
            return Ok(());
        }
        cmd.env("ARMETIQ_EXTERNAL_MCP", config);
    }
    write_extension(scratch)?;
    cmd.arg("-e").arg(scratch.join("external-mcp.js"));
    Ok(())
}

pub(crate) fn write_extension(scratch: &Path) -> Result<(), String> {
    fs::write(
        scratch.join("external-mcp.js"),
        include_str!("external-mcp.js"),
    )
    .map_err(|error| format!("Could not prepare external MCP extension: {error}"))
}

/// Resolve the same global servers and imports for the remote engine. ARMETIQ's servers
/// run on this PC unless marked remote; imports from tools on this
/// PC run here too, while a project's own servers run with the project on the remote machine.
pub(crate) fn write_remote(app: &AppHandle, imports: Imports, config: &Path) -> Result<(), String> {
    use crate::remote_server::{MCP_RUNS_ON, RemoteMcp};
    let own = crate::tool_settings::user_mcp_servers(app)?;
    let mut servers = BTreeMap::new();
    for (imports, local) in [(imports.user, true), (imports.workspace, false)] {
        for (key, (name, config)) in imports {
            servers.insert(
                key,
                RemoteMcp {
                    name,
                    config,
                    local,
                },
            );
        }
    }
    for (name, config) in own {
        let key = name.replace('-', "_");
        if config.get("enabled").and_then(Value::as_bool) == Some(false) {
            servers.remove(&key);
            continue;
        }
        servers.insert(
            key,
            RemoteMcp {
                local: config.get(MCP_RUNS_ON).and_then(Value::as_str) != Some("remote"),
                name,
                config,
            },
        );
    }
    let servers: Vec<_> = servers.into_values().collect();
    let json = serde_json::to_vec(&servers).map_err(|_| "Could not encode MCP settings.")?;
    fs::write(config, json).map_err(|error| format!("Could not prepare MCP settings: {error}"))
}
