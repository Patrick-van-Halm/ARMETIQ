use std::{collections::HashSet, fs, io::ErrorKind, path::Path};

use serde::{Deserialize, Serialize, de::DeserializeOwned};

use super::{Catalog, supported_efforts, supported_speeds};

pub(crate) const SESSION_FILE: &str = "agent-profile.json";

#[derive(Clone, Deserialize, PartialEq, Serialize)]
pub struct Target {
    pub(super) provider: String,
    pub(super) id: String,
    pub(super) effort: String,
    pub(super) speed: String,
}

#[derive(Clone, Deserialize, PartialEq, Serialize)]
struct Case {
    name: String,
    description: String,
    #[serde(flatten)]
    target: Target,
}

#[derive(Clone, Deserialize, PartialEq, Serialize)]
pub struct Profile {
    pub(super) id: String,
    name: String,
    pub(super) orchestrator: Target,
    cases: Vec<Case>,
}

impl Target {
    pub(super) fn validate(&self, catalog: &Catalog, tiers: &[String]) -> Result<(), String> {
        let model = catalog
            .models
            .iter()
            .find(|m| m.key.provider == self.provider && m.key.id == self.id)
            .ok_or_else(|| {
                format!(
                    "Model {}/{} is no longer available.",
                    self.provider, self.id
                )
            })?;
        if !supported_efforts(model).contains(&self.effort) {
            return Err(format!(
                "{} does not support effort '{}'.",
                model.name, self.effort
            ));
        }
        if self.speed != "default" && !supported_speeds(model, tiers).contains(&self.speed) {
            return Err(format!(
                "{} does not support speed '{}'.",
                model.name, self.speed
            ));
        }
        Ok(())
    }
}

impl Profile {
    pub(super) fn validate(&mut self, catalog: &Catalog, tiers: &[String]) -> Result<(), String> {
        self.name = self.name.trim().to_owned();
        if self.id.trim().is_empty() || self.name.is_empty() {
            return Err("Give the agent a name and ID.".into());
        }
        self.orchestrator.validate(catalog, tiers)?;
        let mut names = HashSet::new();
        for case in &mut self.cases {
            case.name = case.name.trim().to_owned();
            case.description = case.description.trim().to_owned();
            if case.name.is_empty()
                || case.description.is_empty()
                || !names.insert(case.name.to_lowercase())
            {
                return Err("Give each case a unique name and a description.".into());
            }
            case.target.validate(catalog, tiers)?;
        }
        Ok(())
    }
}

pub(crate) fn read<T: DeserializeOwned>(path: &Path) -> Result<Option<T>, String> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|e| format!("Invalid agent settings: {e}")),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("Could not read agent settings: {e}")),
    }
}

pub(super) fn write<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let file =
        tempfile::NamedTempFile::new_in(path.parent().ok_or("Missing agent settings directory.")?)
            .map_err(|e| e.to_string())?;
    serde_json::to_writer(file.as_file(), value).map_err(|e| e.to_string())?;
    file.persist(path)
        .map_err(|e| format!("Could not save agent settings: {e}"))?;
    Ok(())
}

pub(super) fn select(path: &Path, profile: Option<&Profile>) -> Result<(), String> {
    if let Some(profile) = profile {
        write(path, profile)?;
    } else if let Err(e) = fs::remove_file(path)
        && e.kind() != ErrorKind::NotFound
    {
        return Err(format!("Could not clear selected agent: {e}"));
    }
    crate::remote_server::sync_session_file(path)
}
