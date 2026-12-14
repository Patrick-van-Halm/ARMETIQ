use serde::Serialize;
use serde_json::Value;
use std::{fs, path::Path};
use tauri::{AppHandle, Emitter, State};

use crate::{Host, run_blocking, session_store::app_data};

#[derive(Clone, Serialize)]
pub(crate) struct RenamedStack {
    pub id: String,
    pub name: String,
}

#[tauri::command]
pub(crate) async fn rename_stack(
    app: AppHandle,
    host: State<'_, Host>,
    id: String,
    expected_name: String,
    name: String,
) -> Result<RenamedStack, String> {
    let host = host.inner().clone();
    let data = app_data(&app)?;
    run_blocking(move || {
        let mut state = host.lock()?;
        let renamed = rename(&data, &id, &expected_name, &name)?;
        let main_root = data.join("stacks").join(id);
        if let Some(workspace) = state.workspace.as_mut()
            && workspace.main_root == main_root
            && workspace.stack_name.is_some()
        {
            workspace.stack_name = Some(renamed.name.clone());
        }
        // Notification failure must not report a persisted rename as unsaved.
        let _ = app.emit("stack-renamed", &renamed);
        Ok(renamed)
    })
    .await
}

fn rename(data: &Path, id: &str, expected_name: &str, name: &str) -> Result<RenamedStack, String> {
    if !crate::valid_id(id) {
        return Err("Invalid stack ID.".into());
    }
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 80 || name.chars().any(char::is_control) {
        return Err("Enter a stack name of 1 to 80 characters without control characters.".into());
    }

    let dir = data.join("stacks").join(id);
    let path = dir.join("stack.json");
    if !fs::symlink_metadata(&dir).is_ok_and(|entry| entry.is_dir())
        || !fs::symlink_metadata(&path).is_ok_and(|entry| entry.is_file())
    {
        return Err("Could not find the saved stack definition.".into());
    }
    let bytes = fs::read(&path).map_err(|err| format!("Could not open saved stack data: {err}"))?;
    // Validate as a stack, but keep the original fields (including any this version does not know).
    serde_json::from_slice::<crate::stack::Stack>(&bytes)
        .map_err(|err| format!("Invalid saved stack data: {err}"))?;
    let mut definition: Value =
        serde_json::from_slice(&bytes).map_err(|err| format!("Invalid saved stack data: {err}"))?;
    if definition["id"].as_str() != Some(id) {
        return Err("Saved stack has an invalid identity.".into());
    }
    if definition["name"].as_str() != Some(expected_name) {
        return Err(
            "This stack was already renamed. Reopen the workspace picker to try again.".into(),
        );
    }

    if name != expected_name {
        definition["name"] = name.into();
        let mut file = tempfile::NamedTempFile::new_in(&dir)
            .map_err(|err| format!("Could not prepare stack data: {err}"))?;
        serde_json::to_writer(file.as_file_mut(), &definition)
            .map_err(|err| format!("Could not encode stack data: {err}"))?;
        file.as_file()
            .sync_all()
            .map_err(|err| format!("Could not save stack data: {err}"))?;
        file.persist(path)
            .map_err(|err| format!("Could not save stack data: {}", err.error))?;
    }
    Ok(RenamedStack {
        id: id.into(),
        name: name.into(),
    })
}

#[tauri::command]
pub(crate) async fn list_archived_stacks(
    app: AppHandle,
) -> Result<Vec<crate::stack::Stack>, String> {
    let data = app_data(&app)?;
    run_blocking(move || crate::stack::list_by_archive(&data, true)).await
}

#[tauri::command]
pub(crate) async fn set_stack_archived(
    app: AppHandle,
    host: State<'_, Host>,
    id: String,
    archived: bool,
) -> Result<(), String> {
    let data = app_data(&app)?;
    let host = host.inner().clone();
    run_blocking(move || {
        if !crate::valid_id(&id) {
            return Err("Invalid stack ID.".into());
        }
        let dir = data.join("stacks").join(&id);
        let state = host.lock()?;
        if archived
            && state
                .workspace
                .as_ref()
                .is_some_and(|workspace| workspace.main_root == dir)
        {
            return Err("Switch to a different project before archiving this stack.".into());
        }
        if !fs::symlink_metadata(&dir).is_ok_and(|entry| entry.is_dir())
            || !fs::symlink_metadata(dir.join("stack.json")).is_ok_and(|entry| entry.is_file())
        {
            return Err("Could not find the saved stack definition.".into());
        }
        let marker = dir.join(crate::stack::ARCHIVED);
        let result = if archived {
            crate::session_store::archive_session(&dir)
        } else {
            fs::remove_file(marker)
        };
        match result {
            Ok(()) => Ok(()),
            Err(error) if !archived && error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(format!("Could not update the stack archive: {error}")),
        }
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn renaming_changes_only_the_display_name_and_rejects_a_stale_edit() {
        let data = tempfile::tempdir().unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let dir = data.path().join("stacks").join(&id);
        fs::create_dir_all(&dir).unwrap();
        let mut definition = json!({
            "id": id,
            "name": "Before",
            "members": [
                {"path": "repo-a", "target": {"kind": "local"}, "label": "repo-a"},
                {"path": "repo-b", "target": {"kind": "local"}, "label": "repo-b"}
            ],
            "futureField": {"keep": true}
        });
        let path = dir.join("stack.json");
        fs::write(&path, definition.to_string()).unwrap();

        let renamed = rename(data.path(), &id, "Before", " After ").unwrap();
        assert_eq!(
            (renamed.id.as_str(), renamed.name.as_str()),
            (id.as_str(), "After")
        );
        assert!(rename(data.path(), &id, "Before", "Stale").is_err());
        definition["name"] = json!("After");
        let saved: Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
        assert_eq!(saved, definition);
    }
}
