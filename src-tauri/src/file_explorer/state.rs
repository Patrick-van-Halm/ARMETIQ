use std::{collections::BTreeMap, fs, io, path::Path};

use serde_json::Value;
use sha2::{Digest, Sha256};

const MAX_ENTRY: u64 = 4 * 1024 * 1024;

pub(super) fn load(directory: &Path) -> Result<BTreeMap<String, Value>, String> {
    let entries = match fs::read_dir(directory) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(BTreeMap::new()),
        Err(error) => return Err(format!("Could not read the Files state folder: {error}")),
    };
    let mut state = BTreeMap::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(std::ffi::OsStr::to_str) != Some("json")
            || !entry.file_type().is_ok_and(|kind| kind.is_file())
            || !entry.metadata().is_ok_and(|info| info.len() <= MAX_ENTRY)
        {
            continue;
        }
        let Ok(bytes) = fs::read(path) else { continue };
        if let Ok((key, value)) = serde_json::from_slice::<(String, Value)>(&bytes)
            && accepted(&key)
        {
            state.insert(key, value);
        }
    }
    Ok(state)
}

fn accepted(key: &str) -> bool {
    key.len() <= 16_384
        && [
            "armetiq:file-position:",
            "armetiq:file-folders:",
            "armetiq:workspace-files:",
            "armetiq:file-draft:",
        ]
        .iter()
        .any(|prefix| key.starts_with(prefix))
}

pub(super) fn write(directory: &Path, key: String, value: Option<Value>) -> Result<(), String> {
    if !accepted(&key) {
        return Err("Invalid Files state key.".into());
    }
    let path = directory.join(format!("{:x}.json", Sha256::digest(key.as_bytes())));
    let save_error = |error: io::Error| format!("Could not back up the Files state: {error}");
    let Some(value) = value else {
        return match fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(save_error(error)),
        };
    };
    let bytes = serde_json::to_vec(&(key, value)).map_err(|error| error.to_string())?;
    if bytes.len() as u64 > MAX_ENTRY {
        return Err("This draft is too large to back up.".into());
    }
    fs::create_dir_all(directory).map_err(save_error)?;
    let file = tempfile::NamedTempFile::new_in(directory).map_err(save_error)?;
    use std::io::Write;
    file.as_file().write_all(&bytes).map_err(save_error)?;
    file.as_file().sync_all().map_err(save_error)?;
    file.persist(path)
        .map_err(|error| save_error(error.error))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn backup_round_trips_and_removes_only_the_discarded_draft() {
        let dir = tempfile::tempdir().unwrap();
        let key = "armetiq:file-draft:C:\\repo\0src/file.rs";
        let other = "armetiq:workspace-files:C:\\repo";
        let updated = json!({"base": "old\r\n", "text": "edited\n"});
        write(
            dir.path(),
            key.into(),
            Some(json!({"base": "old\r\n", "text": "first"})),
        )
        .unwrap();
        write(
            dir.path(),
            other.into(),
            Some(json!({"path": "src/file.rs"})),
        )
        .unwrap();
        write(dir.path(), key.into(), Some(updated.clone())).unwrap();
        assert_eq!(load(dir.path()).unwrap()[key], updated);
        write(dir.path(), key.into(), None).unwrap();
        assert_eq!(
            load(dir.path()).unwrap().keys().collect::<Vec<_>>(),
            vec![other]
        );
    }
}
