//! Native file and folder pickers.

use std::path::PathBuf;

use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

#[tauri::command]
pub async fn browse_ssh_key(app: AppHandle) -> Result<Option<PathBuf>, String> {
    crate::run_blocking(move || {
        app.dialog()
            .file()
            .blocking_pick_file()
            .map(|file| {
                file.into_path()
                    .map_err(|err| format!("Choose a local key file: {err}"))
            })
            .transpose()
    })
    .await
}

#[tauri::command]
pub async fn browse_workspace_folder(app: AppHandle) -> Result<Option<PathBuf>, String> {
    crate::run_blocking(move || {
        app.dialog()
            .file()
            .blocking_pick_folder()
            .map(|selected| {
                selected
                    .into_path()
                    .map_err(|err| format!("Choose a local directory: {err}"))
            })
            .transpose()
    })
    .await
}

#[tauri::command]
pub async fn browse_workspace_folders(app: AppHandle) -> Result<Vec<PathBuf>, String> {
    crate::run_blocking(move || {
        app.dialog()
            .file()
            .blocking_pick_folders()
            .unwrap_or_default()
            .into_iter()
            .map(|selected| {
                selected
                    .into_path()
                    .map_err(|err| format!("Choose a local directory: {err}"))
            })
            .collect()
    })
    .await
}
