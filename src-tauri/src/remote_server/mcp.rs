//! MCP servers for a remote session. A server that runs on this PC starts on Windows when the
//! remote engine connects to it; the engine reaches it through a bridge and an ARMETIQ server
//! tunnel. A server that runs on the remote machine is passed to the engine unchanged.

use super::connection::{Connection, Process};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::{collections::BTreeMap, path::Path};

/// Set by `external_mcp::apply` for remote sessions: a file listing [`RemoteMcp`] entries.
pub const SERVERS_ENV: &str = "ARMETIQ_REMOTE_MCP";
/// The engine reads its MCP servers from this variable (see `external-mcp.js`).
pub const ENGINE_ENV: &str = "ARMETIQ_EXTERNAL_MCP_JSON";
/// Marks a server in `mcp.json` that runs on the remote machine. Pi ignores unknown fields.
pub const RUNS_ON: &str = "armetiqRunsOn";

#[derive(Serialize, Deserialize)]
pub struct RemoteMcp {
    pub name: String,
    pub config: Value,
    /// Runs on this PC rather than on the remote machine.
    pub local: bool,
}

/// Converts the listed servers for the engine and allows the tunnels they use.
/// Returns the engine's configuration and the tunnel keys to forget when the session ends.
pub(super) fn prepare(
    file: &Path,
    connection: &Connection,
    home: &Path,
) -> Result<(String, Vec<String>), String> {
    let unavailable = "Could not prepare MCP servers for the remote session.";
    let servers: Vec<RemoteMcp> = std::fs::read(file)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .ok_or(unavailable)?;
    let info = connection.info();
    let mut user = Map::new();
    let mut keys = Vec::new();
    for RemoteMcp {
        name,
        mut config,
        local,
    } in servers
    {
        let Some(fields) = config.as_object_mut() else {
            continue;
        };
        fields.remove(RUNS_ON);
        if local && fields.contains_key("command") {
            // Servers whose settings need a command to resolve can't be started here yet.
            let Some(process) = windows_process(fields, home) else {
                continue;
            };
            let id = uuid::Uuid::new_v4().simple().to_string();
            let key = format!("mcp/{id}");
            connection.allow_tunnel(key.clone(), process)?;
            keys.push(key);
            for field in ["command", "args", "env", "cwd", "type"] {
                fields.remove(field);
            }
            fields.insert("command".into(), info.engine.clone().into());
            fields.insert("args".into(), json!([info.bridge, "mcp", id]));
            fields.insert(
                "env".into(),
                json!({
                    "BUN_BE_BUN": "1",
                    "ARMETIQ_SERVER_SOCKET": info.socket.replace('$', "$$"),
                    "ARMETIQ_SERVER_TOKEN": info.token,
                }),
            );
        }
        user.insert(name.replace('-', "_"), json!([name, config]));
    }
    let engine =
        serde_json::to_string(&json!({"user": user, "workspace": {}})).map_err(|_| unavailable)?;
    Ok((engine, keys))
}

fn home_path(value: &str, home: &Path) -> String {
    match value
        .strip_prefix("~/")
        .or_else(|| value.strip_prefix("~\\"))
    {
        Some(rest) => home.join(rest).to_string_lossy().into_owned(),
        None => value.to_owned(),
    }
}

/// Resolves an `env` value as Pi would: `${NAME}` reads a variable and `$$` is a literal `$`.
/// A leading `!` runs a command, which isn't supported for servers on this PC yet.
fn env_value(value: &str) -> Option<String> {
    if value.starts_with('!') {
        return None;
    }
    // ARMETIQ escapes a literal leading `!` as `$!`.
    let value = value
        .strip_prefix('$')
        .filter(|rest| rest.starts_with('!'))
        .unwrap_or(value);
    let mut result = String::new();
    let mut rest = value;
    while let Some(index) = rest.find('$') {
        result.push_str(&rest[..index]);
        rest = &rest[index + 1..];
        if let Some(after) = rest.strip_prefix('$') {
            result.push('$');
            rest = after;
        } else if let Some((name, after)) = rest
            .strip_prefix('{')
            .and_then(|inner| inner.split_once('}'))
        {
            result.push_str(&std::env::var(name).unwrap_or_default());
            rest = after;
        } else {
            result.push('$');
        }
    }
    result.push_str(rest);
    Some(result)
}

fn windows_process(fields: &Map<String, Value>, home: &Path) -> Option<Process> {
    let command = home_path(fields.get("command")?.as_str()?, home);
    let args = match fields.get("args") {
        Some(args) => args
            .as_array()?
            .iter()
            .map(|arg| Some(home_path(arg.as_str()?, home)))
            .collect::<Option<Vec<_>>>()?,
        None => Vec::new(),
    };
    let mut env = BTreeMap::new();
    if let Some(values) = fields.get("env") {
        for (name, value) in values.as_object()? {
            env.insert(name.clone(), env_value(value.as_str()?)?);
        }
    }
    let cwd = match fields.get("cwd") {
        Some(cwd) => {
            let cwd = home_path(cwd.as_str()?, home);
            // Pi resolves a relative folder against the session; on this PC, use the home folder.
            Some(if Path::new(&cwd).is_absolute() {
                cwd
            } else {
                home.join(cwd).to_string_lossy().into_owned()
            })
        }
        None => Some(home.to_string_lossy().into_owned()),
    };
    Some(Process {
        command,
        args,
        cwd,
        env,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_server_settings_for_this_pc() {
        // SAFETY: The test sets a variable no other test reads.
        unsafe { std::env::set_var("ARMETIQ_MCP_TEST_KEY", "secret") };
        assert_eq!(
            env_value("${ARMETIQ_MCP_TEST_KEY}").as_deref(),
            Some("secret")
        );
        assert_eq!(
            env_value("a$$b ${ARMETIQ_MCP_TEST_KEY}").as_deref(),
            Some("a$b secret")
        );
        assert_eq!(env_value("$!literal").as_deref(), Some("!literal"));
        assert_eq!(env_value("!gh auth token"), None);

        let home = Path::new(if cfg!(windows) {
            r"C:\Users\me"
        } else {
            "/home/me"
        });
        let config = json!({
            "command": "npx",
            "args": ["-y", "~/server.js"],
            "env": {"KEY": "${ARMETIQ_MCP_TEST_KEY}"},
        });
        let process = windows_process(config.as_object().unwrap(), home).unwrap();
        assert_eq!(process.command, "npx");
        assert_eq!(process.args[1], home.join("server.js").to_string_lossy());
        assert_eq!(process.env["KEY"], "secret");
        assert_eq!(process.cwd.as_deref(), home.to_str());

        let command_env = json!({"command": "x", "env": {"KEY": "!cat key"}});
        assert!(windows_process(command_env.as_object().unwrap(), home).is_none());
    }
}
