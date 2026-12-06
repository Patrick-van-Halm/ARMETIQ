use std::{
    collections::BTreeMap,
    fs,
    io::{self, Write},
    path::Path,
    sync::Mutex,
};

use tauri::{AppHandle, State};

use crate::session_store::app_data;

type Preferences = BTreeMap<String, String>;
const FILE_NAME: &str = "desktop-preferences.json";

#[derive(Default)]
pub struct DesktopPreferences(Mutex<()>);

fn load(directory: &Path) -> io::Result<Preferences> {
    match fs::read(directory.join(FILE_NAME)) {
        Ok(contents) => serde_json::from_slice(&contents).map_err(io::Error::other),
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
    fs::create_dir_all(directory)?;
    let mut file = tempfile::NamedTempFile::new_in(directory)?;
    serde_json::to_writer(file.as_file_mut(), &preferences)?;
    file.flush()?;
    file.persist(directory.join(FILE_NAME))?;
    Ok(())
}

#[tauri::command]
pub fn load_desktop_preferences(app: AppHandle) -> Result<Preferences, String> {
    load(&app_data(&app)?).map_err(|error| format!("Could not read desktop settings: {error}"))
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
