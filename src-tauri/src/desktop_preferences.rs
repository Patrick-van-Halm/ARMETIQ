use std::{
    collections::BTreeMap,
    fs,
    io::{self, Write},
    path::Path,
    sync::Mutex,
};

use tauri::{AppHandle, Manager, State};

// Only these typed, non-secret preferences can be moved between installations.
pub(crate) const PORTABLE: &[&str] = &[
    "confirm-one-off-close",
    "armetiq:auto-continue-after-limit",
    "desktop:attention",
    "desktop:finished",
    "desktop:failure",
    "desktop:names",
    "desktop:scale",
    "desktop:startup",
    "desktop:quiet-start",
    "desktop:quiet-end",
];
const RECOVERY_FILE: &str = "desktop-preferences.recovery.json";

use crate::session_store::app_data;

type Preferences = BTreeMap<String, String>;
const FILE_NAME: &str = "desktop-preferences.json";

#[derive(Default)]
pub struct DesktopPreferences(Mutex<()>);

fn load(directory: &Path) -> io::Result<Preferences> {
    match fs::read(directory.join(FILE_NAME)) {
        Ok(contents) => serde_json::from_slice(&contents)
            .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Preferences::new()),
        Err(error) => Err(error),
    }
}

fn save(directory: &Path, key: String, value: String) -> io::Result<()> {
    let mut preferences = load(directory)?;
    if preferences.get(&key) == Some(&value) {
        return Ok(());
    }

    preferences.insert(key, value);
    write(directory, &preferences)
}

fn write(directory: &Path, preferences: &Preferences) -> io::Result<()> {
    fs::create_dir_all(directory)?;
    let mut file = tempfile::NamedTempFile::new_in(directory)?;
    serde_json::to_writer(file.as_file_mut(), preferences)?;
    file.flush()?;
    file.persist(directory.join(FILE_NAME))?;
    Ok(())
}

#[tauri::command]
pub fn load_desktop_preferences(app: AppHandle) -> Result<Preferences, String> {
    load(&app_data(&app)?).map_err(|error| {
        if error.kind() == io::ErrorKind::InvalidData {
            "Desktop settings file is invalid. Back it up and reset preferences to continue."
                .to_owned()
        } else {
            format!("Could not read desktop settings: {error}")
        }
    })
}

pub(crate) fn worktree_projects(
    app: AppHandle,
) -> Result<crate::worktree_lifecycle::Projects, String> {
    let mut projects = crate::worktree_lifecycle::Projects::new();
    for (key, value) in load_desktop_preferences(app)? {
        if let Some(root) = key.strip_prefix("armetiq:worktree-setup:") {
            let settings = serde_json::from_str(&value)
                .map_err(|e| format!("Invalid worktree settings for {root}: {e}"))?;
            projects.insert(root.to_owned(), settings);
        }
    }
    Ok(projects)
}

#[tauri::command]
pub fn write_desktop_preference(
    app: AppHandle,
    state: State<'_, DesktopPreferences>,
    key: String,
    value: String,
) -> Result<(), String> {
    let _write = state.0.lock().map_err(|error| error.to_string())?;
    save(&app_data(&app)?, key, value)
        .map_err(|error| format!("Could not save desktop settings: {error}"))
}

#[tauri::command]
pub fn recover_desktop_preferences(
    app: AppHandle,
    state: State<'_, DesktopPreferences>,
) -> Result<(), String> {
    let _write = state.0.lock().map_err(|error| error.to_string())?;
    let directory = app_data(&app)?;
    recover(&directory)
        .map_err(|error| format!("Could not back up and reset desktop settings: {error}"))
}

fn recover(directory: &Path) -> io::Result<()> {
    match load(directory) {
        Ok(_) => return Ok(()),
        Err(error) if error.kind() != io::ErrorKind::InvalidData => return Err(error),
        Err(_) => {}
    }
    let mut backup = tempfile::NamedTempFile::new_in(directory)?;
    io::copy(
        &mut fs::File::open(directory.join(FILE_NAME))?,
        backup.as_file_mut(),
    )?;
    backup.as_file_mut().sync_all()?;
    let destination = directory.join(RECOVERY_FILE);
    if backup.persist_noclobber(&destination).is_err() {
        return Err(io::Error::other(
            "Move the existing desktop-preferences.recovery.json backup out of the settings folder first.",
        ));
    }
    write(directory, &Preferences::new())
}

#[tauri::command]
pub fn replace_desktop_preferences(
    app: AppHandle,
    state: State<'_, DesktopPreferences>,
    values: Preferences,
) -> Result<Preferences, String> {
    let _write = state.0.lock().map_err(|error| error.to_string())?;
    let directory = app_data(&app)?;
    let mut preferences = load(&directory).map_err(|error| error.to_string())?;
    replace_portable(&mut preferences, values)?;
    write(&directory, &preferences).map_err(|error| error.to_string())?;
    Ok(preferences)
}

pub(crate) fn patch_portable(app: &AppHandle, values: Preferences) -> Result<(), String> {
    let state = app.state::<DesktopPreferences>();
    let _write = state.0.lock().map_err(|error| error.to_string())?;
    patch_file(&app_data(app)?, values)
}

fn patch_file(directory: &Path, values: Preferences) -> Result<(), String> {
    validate_portable(&values).map_err(|_| "Unsupported desktop preference or value.")?;
    let mut preferences = load(directory).map_err(|error| error.to_string())?;
    preferences.extend(values);
    write(directory, &preferences).map_err(|error| error.to_string())
}

fn validate_portable(values: &Preferences) -> Result<(), String> {
    if values.iter().any(|(key, value)| {
        !PORTABLE.contains(&key.as_str())
            || !match key.as_str() {
                "desktop:startup" => matches!(value.as_str(), "fresh" | "continue" | "project"),
                "desktop:scale" => value
                    .parse::<u16>()
                    .is_ok_and(|scale| (85..=150).contains(&scale) && scale.is_multiple_of(5)),
                "desktop:quiet-start" | "desktop:quiet-end" => {
                    value.is_empty()
                        || value.split_once(':').is_some_and(|(h, m)| {
                            h.len() == 2
                                && m.len() == 2
                                && h.parse::<u8>().is_ok_and(|v| v < 24)
                                && m.parse::<u8>().is_ok_and(|v| v < 60)
                        })
                }
                _ => matches!(value.as_str(), "true" | "false"),
            }
    }) {
        return Err("The backup contains unsupported preferences.".into());
    }
    Ok(())
}

fn replace_portable(preferences: &mut Preferences, values: Preferences) -> Result<(), String> {
    validate_portable(&values)?;
    preferences.retain(|key, _| !PORTABLE.contains(&key.as_str()));
    preferences.extend(values);
    Ok(())
}

#[tauri::command]
pub fn open_desktop_folder(app: AppHandle, logs: bool) -> Result<(), String> {
    let folder = if logs {
        app.path()
            .app_log_dir()
            .map_err(|error| error.to_string())?
    } else {
        app_data(&app)?
    };
    if logs && !folder.is_dir() {
        return Err("No app logs are available in this location yet.".into());
    }
    fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
    std::process::Command::new("explorer.exe")
        .arg(&folder)
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("Could not open folder: {error}"))
}

fn folder_size(path: &Path) -> u64 {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return 0;
    };
    if meta.is_file() {
        return meta.len();
    }
    if !meta.is_dir() || meta.is_symlink() {
        return 0;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return 0;
        }
    }
    fs::read_dir(path)
        .into_iter()
        .flatten()
        .flatten()
        .map(|item| folder_size(&item.path()))
        .sum()
}

#[tauri::command(async)]
pub fn desktop_settings_storage(app: AppHandle, remove_backup: bool) -> Result<[u64; 6], String> {
    let directory = app_data(&app)?;
    let backup = directory.join(RECOVERY_FILE);
    if remove_backup {
        match fs::remove_file(&backup) {
            Ok(()) => (),
            Err(error) if error.kind() == io::ErrorKind::NotFound => (),
            Err(error) => return Err(format!("Could not remove recovery backup: {error}")),
        }
    }
    let size = |path| {
        fs::symlink_metadata(path)
            .ok()
            .filter(|metadata| metadata.is_file())
            .map_or(0, |metadata| metadata.len())
    };
    Ok([
        size(directory.join(FILE_NAME)),
        size(backup),
        folder_size(&directory.join("sessions")),
        ["pi", "agents", "runtime"]
            .iter()
            .map(|folder| folder_size(&directory.join(folder)))
            .sum(),
        folder_size(&directory.join("npm-cache")),
        folder_size(&directory.join("files-state")),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recovery_preserves_invalid_bytes_and_never_resets_valid_preferences() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE_NAME);
        fs::write(&path, b"invalid").unwrap();
        recover(dir.path()).unwrap();
        assert_eq!(
            fs::read(dir.path().join(RECOVERY_FILE)).unwrap(),
            b"invalid"
        );
        save(dir.path(), "untouched".into(), "yes".into()).unwrap();
        recover(dir.path()).unwrap();
        assert_eq!(load(dir.path()).unwrap()["untouched"], "yes");
        fs::write(&path, b"second").unwrap();
        assert!(recover(dir.path()).is_err());
        assert_eq!(fs::read(path).unwrap(), b"second");
    }

    #[test]
    fn armetiq_patch_preserves_unrelated_preferences_and_rejects_mixed_changes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        save(path, "private".into(), "keep".into()).unwrap();
        let mut values = Preferences::from([("desktop:scale".into(), "115".into())]);
        patch_file(path, values.clone()).unwrap();
        values.insert("desktop:scale".into(), "125".into());
        values.insert("private".into(), "replace".into());
        assert!(patch_file(path, values).is_err());
        let saved = load(path).unwrap();
        assert_eq!(saved["desktop:scale"], "115");
        assert_eq!(saved["private"], "keep");
    }

    #[test]
    fn restore_only_replaces_allowlisted_preferences_and_rejects_strings() {
        let mut current = Preferences::from([("token".into(), "keep".into())]);
        let invalid = Preferences::from([(PORTABLE[0].into(), "secret".into())]);
        assert!(replace_portable(&mut current, invalid).is_err());
        let valid = Preferences::from([(PORTABLE[0].into(), "false".into())]);
        replace_portable(&mut current, valid).unwrap();
        assert_eq!(current[PORTABLE[0]], "false");
        assert_eq!(current["token"], "keep");
        replace_portable(&mut current, Preferences::new()).unwrap();
        assert!(!current.contains_key(PORTABLE[0]));
    }
}
