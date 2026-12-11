//! Additional GitLab accounts. glab stores its browser credential by host, not by user.
//! Keep extra access tokens in separate system credential entries, never in the account index.

use std::{collections::BTreeMap, fs, path::Path};

use serde::{Deserialize, Serialize};

pub(super) const BROWSER: &str = "browser";
const STORE_ERROR: &str = "Could not access the GitLab account settings.";

#[derive(Default, Deserialize, Serialize)]
pub(super) struct GitlabAccounts {
    pub selected: Option<String>,
    pub tokens: BTreeMap<String, String>,
}

fn index(dir: &Path) -> std::path::PathBuf {
    dir.join("gitlab-accounts.json")
}

impl GitlabAccounts {
    pub fn read(dir: &Path) -> Result<Self, String> {
        match fs::read(index(dir)) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| STORE_ERROR.into()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Self::default()),
            Err(_) => Err(STORE_ERROR.into()),
        }
    }

    pub fn save(&self, dir: &Path) -> Result<(), String> {
        fs::create_dir_all(dir).map_err(|_| STORE_ERROR)?;
        let mut file = tempfile::NamedTempFile::new_in(dir).map_err(|_| STORE_ERROR)?;
        serde_json::to_writer(&mut file, self).map_err(|_| STORE_ERROR)?;
        file.persist(index(dir)).map_err(|_| STORE_ERROR)?;
        Ok(())
    }

    pub fn active_token(dir: &Path) -> Result<Option<String>, String> {
        let state = Self::read(dir)?;
        let Some(id) = state.selected.filter(|id| id != BROWSER) else {
            return Ok(None);
        };
        if !state.tokens.contains_key(&id) {
            return Err("The selected GitLab account is no longer connected.".into());
        }
        credential(&id, Credential::Read)
    }
}

pub(super) enum Credential<'a> {
    Read,
    Save(&'a str),
    Remove,
}

pub(super) fn credential(id: &str, action: Credential<'_>) -> Result<Option<String>, String> {
    const ERROR: &str = "Could not access the GitLab token in the system credential store.";
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    {
        let entry = keyring::Entry::new("ARMETIQ GitLab Accounts", id).map_err(|_| ERROR)?;
        match action {
            Credential::Read => entry.get_password().map(Some).map_err(|_| ERROR.into()),
            Credential::Save(token) => entry
                .set_password(token)
                .map(|()| None)
                .map_err(|_| ERROR.into()),
            Credential::Remove => match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => Ok(None),
                Err(_) => Err(ERROR.into()),
            },
        }
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        let _ = (id, action);
        Err(ERROR.into())
    }
}
