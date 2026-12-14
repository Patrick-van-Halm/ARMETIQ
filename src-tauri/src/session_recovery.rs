use crate::{Host, app_data, workspace};
use std::{fs, path::PathBuf};
use tauri::{AppHandle, State};

/// Recovery content is private to the desktop, including pending atomic writes.
pub(crate) fn desktop_only(path: &std::path::Path) -> bool {
    path.file_name()
        .and_then(|v| v.to_str())
        .is_some_and(|name| {
            let name = name.trim_end_matches([' ', '.']).to_ascii_lowercase();
            name == "composer.json"
                || name == "manual-title.txt"
                || name.starts_with("composer.draft-")
        })
}

fn composer_path(host: &Host, id: &str, process: &str) -> Result<PathBuf, String> {
    let state = host.lock()?;
    let session = state
        .sessions
        .get(id)
        .filter(|s| !s.one_off && s.process_id == process)
        .ok_or("This saved conversation is no longer open.")?;
    Ok(session.dir.join("composer.json"))
}

#[tauri::command]
pub(crate) fn read_composer(
    host: State<'_, Host>,
    session_id: String,
    process_id: String,
) -> Result<Option<String>, String> {
    let path = composer_path(&host, &session_id, &process_id)?;
    match fs::symlink_metadata(&path) {
        Ok(meta) if meta.is_file() => fs::read_to_string(path)
            .map(Some)
            .map_err(|e| e.to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        _ => Err("Cannot safely open this draft.".into()),
    }
}

#[tauri::command]
pub(crate) async fn save_composer(
    host: State<'_, Host>,
    session_id: String,
    process_id: String,
    contents: Option<String>,
) -> Result<(), String> {
    let path = composer_path(&host, &session_id, &process_id)?;
    crate::run_blocking(move || {
        if let Some(contents) = contents {
            let tmp = path.with_extension(format!("draft-{}", uuid::Uuid::new_v4()));
            let result = fs::write(&tmp, contents).and_then(|_| fs::rename(&tmp, path));
            if result.is_err() {
                let _ = fs::remove_file(tmp);
            }
            result.map_err(|e| e.to_string())
        } else {
            match fs::remove_file(path) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
                _ => Ok(()),
            }
        }
    })
    .await
}

#[tauri::command]
pub(crate) fn close_saved_session(
    app: AppHandle,
    host: State<'_, Host>,
    checkout: PathBuf,
    session_id: String,
    process_id: String,
) -> Result<(), String> {
    let mut state = host.lock()?;
    let Some(session) = state.sessions.get(&session_id) else {
        return Ok(());
    };
    if session.one_off || session.root != checkout || session.process_id != process_id {
        return Err("The conversation changed. Reopen it and try again.".into());
    }
    if state.active.as_ref() == Some(&session_id) {
        workspace::remember(&app_data(&app)?, state.workspace()?, None)?;
        state.active = None;
    }
    let stopped = state.sessions.remove(&session_id);
    drop(state);
    drop(stopped);
    Ok(())
}
