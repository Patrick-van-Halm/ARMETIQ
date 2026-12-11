//! When the Windows Claude Code sign-in expires, as Claude Code itself reports it. WSL and SSH
//! sessions use this sign-in too, so it is the one Settings shows.

use std::{path::Path, process::Command, time::Duration};

use crate::agent_runtime::{self, CLAUDE};

pub fn expires_at(app_data: &Path) -> Option<String> {
    let (_, node) = agent_runtime::node(app_data)?;
    let (_, entry) = agent_runtime::agent(app_data, &CLAUDE)?;
    let mut command = Command::new(node);
    command.arg(entry).args(["--cli", "auth", "status"]);
    // Report Claude Code's own sign-in, as the Claude agent uses it (see claude-agent.js).
    for key in [
        "ANTHROPIC_API_KEY",
        "ANTHROPIC_AUTH_TOKEN",
        "CLAUDE_CODE_OAUTH_TOKEN",
        "CLAUDECODE",
        "CLAUDE_CODE_ENTRYPOINT",
    ] {
        command.env_remove(key);
    }
    let output = agent_runtime::run(&mut command, Duration::from_secs(15)).ok()?;
    let status: serde_json::Value = serde_json::from_str(&output).ok()?;
    if status["loggedIn"] != true {
        return None;
    }
    status["loginExpiresAt"].as_str().map(str::to_owned)
}
