//! Picks the GitHub account an agent session's `gh` uses, from the workspace's GitHub remotes.
//! With several accounts signed in, the account named like the repository owner or belonging to
//! the owner organization wins over the globally active one.

use std::{collections::HashMap, path::Path, process::Command, sync::Mutex, time::Duration};

use super::{
    Provider,
    cli::{Tool, account, command, installed},
    parse_remote,
};
use crate::remote_folders::command_output;

const TIMEOUT: Duration = Duration::from_secs(8);

/// Owner → chosen login (None: no account matched). Cleared when accounts change.
static CHOSEN: Mutex<Option<HashMap<String, Option<String>>>> = Mutex::new(None);

pub(super) fn forget() {
    if let Ok(mut cache) = CHOSEN.lock() {
        *cache = None;
    }
}

/// The token of the account that fits the workspace at `cwd`, when it is not the active one.
pub(crate) fn workspace_token(app_data: &Path, cwd: &Path) -> Option<String> {
    owner_token(app_data, github_owners(cwd))
}

/// The token of the account that fits a GitHub `owner/name` repository, when it is not the
/// active one.
pub(super) fn repository_token(app_data: &Path, repository: &str) -> Option<String> {
    let owner = repository.split('/').next()?.to_owned();
    owner_token(app_data, [owner])
}

fn owner_token(app_data: &Path, owners: impl IntoIterator<Item = String>) -> Option<String> {
    let exe = installed(app_data, Tool::Gh)?;
    let signed_in = account(app_data, Tool::Gh).ok()?;
    if signed_in.accounts.len() < 2 {
        return None;
    }
    let logins: Vec<String> = signed_in.accounts.into_iter().map(|a| a.login).collect();
    let login = owners
        .into_iter()
        .find_map(|owner| choose(app_data, &exe, &logins, &owner))?;
    if signed_in.account.as_deref() == Some(login.as_str()) {
        return None;
    }
    token(app_data, &exe, &login)
}

fn github_owners(cwd: &Path) -> Vec<String> {
    let args = ["config", "--null", "--get-regexp", r"^remote\..*\.url$"];
    let Ok(output) = crate::workspace::git(cwd, &args) else {
        return Vec::new();
    };
    let mut owners: Vec<String> = output
        .stdout
        .split(|byte| *byte == 0)
        .filter_map(|entry| std::str::from_utf8(entry).ok()?.split_once('\n'))
        .filter_map(|(name, url)| {
            let (Provider::Github, repository) = parse_remote(url)? else {
                return None;
            };
            let owner = repository.split('/').next()?.to_owned();
            // `origin` decides when remotes disagree.
            Some((name != "remote.origin.url", owner))
        })
        .collect::<std::collections::BTreeSet<_>>()
        .into_iter()
        .map(|(_, owner)| owner)
        .collect();
    owners.dedup();
    owners
}

fn choose(app_data: &Path, exe: &Path, logins: &[String], owner: &str) -> Option<String> {
    let key = owner.to_ascii_lowercase();
    if let Some(chosen) = CHOSEN.lock().ok()?.as_ref().and_then(|c| c.get(&key)) {
        return chosen.clone();
    }
    let chosen = logins
        .iter()
        .find(|login| login.eq_ignore_ascii_case(owner))
        .or_else(|| {
            logins
                .iter()
                .find(|login| is_member(app_data, exe, login, owner))
        })
        .cloned();
    CHOSEN
        .lock()
        .ok()?
        .get_or_insert_default()
        .insert(key, chosen.clone());
    chosen
}

fn is_member(app_data: &Path, exe: &Path, login: &str, org: &str) -> bool {
    let Some(token) = token(app_data, exe, login) else {
        return false;
    };
    let mut command = command(app_data, Tool::Gh, exe);
    command
        .env("GH_TOKEN", token)
        .args(["api", "--hostname", Tool::Gh.host()])
        .arg(format!("user/memberships/orgs/{org}"))
        .args(["--jq", ".state"]);
    run(command).is_some_and(|state| state == "active")
}

fn token(app_data: &Path, exe: &Path, login: &str) -> Option<String> {
    let mut command = command(app_data, Tool::Gh, exe);
    command.args([
        "auth",
        "token",
        "--hostname",
        Tool::Gh.host(),
        "--user",
        login,
    ]);
    run(command).filter(|token| !token.contains(char::is_whitespace))
}

fn run(command: Command) -> Option<String> {
    let output = command_output(command, TIMEOUT).ok()?;
    let text = String::from_utf8(output.stdout).ok()?.trim().to_owned();
    (output.status.success() && !text.is_empty()).then_some(text)
}
