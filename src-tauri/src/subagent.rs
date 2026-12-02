use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
    process::Command,
};

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

#[derive(Deserialize, Serialize)]
pub struct ModelId {
    provider: String,
    id: String,
}

/// Subagents are off by default; missing model options inherit from the session.
#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SubagentSettings {
    #[serde(default)]
    enabled: bool,
    // Flattened so files saved before effort and speed existed still load.
    #[serde(flatten, default)]
    model: Option<ModelId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    effort: Option<String>,
    /// "default", "fast", or "ultrafast"; missing means the session's speed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    speed: Option<String>,
}

const EFFORTS: [&str; 7] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

fn model_file(app_data: &Path) -> PathBuf {
    app_data.join("subagent-model.json")
}

/// Lets the subagent tool start workers with the same tools, skills, and extensions as this session.
pub fn configure(cmd: &mut Command, app_data: &Path, scratch: &Path) -> Result<(), String> {
    let mut args = Vec::new();
    let mut given = cmd.get_args().map(|arg| arg.to_string_lossy().into_owned());
    while let Some(arg) = given.next() {
        match arg.as_str() {
            // A worker runs its own RPC session without the parent's session history.
            "--mode" | "--session-dir" => {
                given.next();
            }
            "--continue" => {}
            _ => args.push(arg),
        }
    }
    let file = scratch.join("subagent-args.json");
    let bytes = serde_json::to_vec(&args).map_err(|_| "Could not encode subagent settings.")?;
    fs::write(&file, bytes).map_err(|err| format!("Could not prepare subagents: {err}"))?;
    cmd.env("ARMETIQ_SUBAGENT_ARGS", file)
        .env("ARMETIQ_SUBAGENT_FILE", model_file(app_data));
    Ok(())
}

#[tauri::command]
pub fn subagent_settings(app: AppHandle) -> Result<SubagentSettings, String> {
    match fs::read(model_file(&crate::app_data(&app)?)) {
        // An unreadable preference falls back to Automatic, like a missing one.
        Ok(contents) => Ok(serde_json::from_slice(&contents).unwrap_or_default()),
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(SubagentSettings::default()),
        Err(err) => Err(format!("Could not read the subagent settings: {err}")),
    }
}

#[tauri::command]
pub fn set_subagent_settings(app: AppHandle, settings: SubagentSettings) -> Result<(), String> {
    let data = crate::app_data(&app)?;
    let path = model_file(&data);
    if let Some(model) = &settings.model
        && (model.provider.trim().is_empty()
            || model.id.trim().is_empty()
            || model.provider.len() > 512
            || model.id.len() > 1024)
    {
        return Err("Invalid provider or model.".into());
    }
    if settings
        .effort
        .as_deref()
        .is_some_and(|level| !EFFORTS.contains(&level))
    {
        return Err("Invalid reasoning effort.".into());
    }
    if settings
        .speed
        .as_deref()
        .is_some_and(|speed| !matches!(speed, "default" | "fast" | "ultrafast"))
    {
        return Err("Invalid subagent speed.".into());
    }
    if !settings.enabled
        && settings.model.is_none()
        && settings.effort.is_none()
        && settings.speed.is_none()
    {
        return match fs::remove_file(&path) {
            Err(err) if err.kind() != ErrorKind::NotFound => {
                Err(format!("Could not reset the subagent settings: {err}"))
            }
            _ => Ok(()),
        };
    }
    fs::create_dir_all(&data)
        .and_then(|()| tempfile::NamedTempFile::new_in(&data))
        .and_then(|file| {
            serde_json::to_writer(file.as_file(), &settings)?;
            file.persist(&path).map_err(|err| err.error)?;
            Ok(())
        })
        .map_err(|err| format!("Could not save the subagent settings: {err}"))
}
