use std::{fs, io::ErrorKind, path::Path};

use portable_pty::CommandBuilder;
use serde_json::Value;
use tauri::{Manager, WebviewWindow, async_runtime};

use super::{local_cwd, require_main};

#[tauri::command]
pub async fn package_scripts(
    window: WebviewWindow,
    cwd: String,
) -> Result<Option<Vec<String>>, String> {
    require_main(&window)?;
    async_runtime::spawn_blocking(move || {
        super::prepare_checkout(window.app_handle(), &cwd)?;
        match super::remote::package_json(&cwd) {
            Some(source) => source?.map(|source| names(&source, false)).transpose(),
            None => scripts(local_cwd(&cwd)?),
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

fn scripts(cwd: &Path) -> Result<Option<Vec<String>>, String> {
    let source = match fs::read_to_string(cwd.join("package.json")) {
        Ok(source) => source,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("Could not read package.json: {error}")),
    };
    names(&source, cfg!(windows)).map(Some)
}

fn names(source: &str, windows: bool) -> Result<Vec<String>, String> {
    let manifest: Value = serde_json::from_str(source.trim_start_matches('\u{feff}'))
        .map_err(|error| format!("Invalid package.json: {error}"))?;
    let names = manifest["scripts"]
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(name, command)| {
            !name.is_empty() && command.is_string() && (!windows || windows_safe_name(name))
        })
        .map(|(name, _)| name.clone())
        .collect();
    Ok(names)
}

fn windows_safe_name(name: &str) -> bool {
    name.chars()
        .all(|ch| ch.is_alphanumeric() || matches!(ch, '-' | '_' | ':' | '.' | '/' | '@'))
}

pub(super) fn command(cwd: &Path, name: &str) -> Result<CommandBuilder, String> {
    // npm is a batch file on Windows. Do not pass shell syntax to cmd.exe.
    if cfg!(windows) && !windows_safe_name(name) {
        return Err(
            "This script name contains characters npm cannot safely receive on Windows.".into(),
        );
    }
    if !scripts(cwd)?.is_some_and(|names| names.iter().any(|entry| entry == name)) {
        return Err("Script is no longer defined in package.json.".into());
    }
    #[cfg(windows)]
    let mut command = {
        let mut shell = super::profiles::command("default", cwd)?;
        shell.args(["/d", "/v:off", "/c", "npm.cmd"]);
        shell
    };
    #[cfg(not(windows))]
    let mut command = CommandBuilder::new("npm");
    command.args(["run", "--", name]);
    command.cwd(cwd);
    Ok(command)
}
