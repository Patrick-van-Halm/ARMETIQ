use std::{
    fs, io,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};

const MIN_WINDOW: u64 = 40_000;
pub(crate) const FILE_NAME: &str = "model-context-limits.json";

#[derive(Deserialize, Serialize)]
struct Entry {
    provider: String,
    id: String,
    tokens: u64,
}

pub struct Limits {
    path: PathBuf,
    entries: Vec<Entry>,
}

pub fn path(app_data: &Path) -> PathBuf {
    app_data.join(FILE_NAME)
}

impl Limits {
    pub fn load(app_data: &Path) -> Result<Self, String> {
        let path = path(app_data);
        let entries = match fs::read(&path) {
            Ok(contents) => serde_json::from_slice(&contents)
                .map_err(|_| "The saved context limits are invalid.")?,
            Err(err) if err.kind() == io::ErrorKind::NotFound => Vec::new(),
            Err(err) => return Err(format!("Could not read the context limits: {err}")),
        };
        Ok(Self { path, entries })
    }

    pub(crate) fn sync(&self) -> Result<(), String> {
        crate::remote_server::sync_context_limits(&self.path)
    }

    pub fn get(&self, provider: &str, id: &str, window: u64) -> Option<u64> {
        self.entries
            .iter()
            .find(|entry| entry.provider == provider && entry.id == id)
            .map(|entry| entry.tokens)
            .filter(|tokens| (minimum(window)..=window).contains(tokens))
    }

    pub fn set(
        &mut self,
        provider: String,
        id: String,
        tokens: Option<u64>,
        window: u64,
    ) -> Result<(), String> {
        if tokens.is_some_and(|value| !(minimum(window)..=window).contains(&value)) {
            return Err(format!(
                "Enter a context limit between {} and {window} tokens.",
                minimum(window)
            ));
        }
        self.entries
            .retain(|entry| entry.provider != provider || entry.id != id);
        if let Some(tokens) = tokens {
            self.entries.push(Entry {
                provider,
                id,
                tokens,
            });
        }
        let dir = self
            .path
            .parent()
            .ok_or("The settings folder is unavailable.")?;
        let save = || -> io::Result<()> {
            fs::create_dir_all(dir)?;
            let file = tempfile::NamedTempFile::new_in(dir)?;
            serde_json::to_writer(file.as_file(), &self.entries)?;
            file.persist(&self.path).map_err(|err| err.error)?;
            Ok(())
        };
        save().map_err(|err| format!("Could not save the context limit: {err}"))
    }
}

pub fn minimum(window: u64) -> u64 {
    window.min(MIN_WINDOW)
}
