mod routes;

use routes::Flow;
use std::{collections::HashSet, fs, io::ErrorKind, path::Path};

use serde::{Deserialize, Serialize, de::DeserializeOwned};

use super::{Catalog, supported_efforts, supported_speeds};

pub(crate) const SESSION_FILE: &str = "agent-profile.json";

#[derive(Clone, Deserialize, PartialEq, Serialize)]
pub struct Target {
    pub(super) provider: String,
    pub(super) id: String,
    pub(super) effort: String,
    #[serde(default = "default_speed")]
    pub(super) speed: String,
}

fn default_speed() -> String {
    "default".into()
}

#[derive(Clone, Deserialize, PartialEq, Serialize)]
struct Helper {
    #[serde(flatten)]
    target: Target,
    max: u64,
}

#[derive(Clone, Deserialize, PartialEq, Serialize)]
pub(super) struct Entry {
    #[serde(flatten)]
    pub(super) target: Target,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    subagent: Option<Helper>,
}

#[derive(Clone, Deserialize, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum QuotaPolicy {
    Wait,
    Fallback { target: Target },
}

#[derive(Clone, Deserialize, PartialEq, Serialize)]
struct Case {
    name: String,
    description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    validates: Option<Vec<String>>,
    #[serde(default, rename = "dependsOn", skip_serializing_if = "Option::is_none")]
    depends_on: Option<Vec<String>>,
    #[serde(default, rename = "onQuota", skip_serializing_if = "Option::is_none")]
    on_quota: Option<QuotaPolicy>,
    #[serde(flatten)]
    entry: Entry,
}

#[derive(Clone, Deserialize, PartialEq, Serialize)]
pub struct Profile {
    pub(super) id: String,
    name: String,
    pub(super) orchestrator: Entry,
    cases: Vec<Case>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    flow: Option<Flow>,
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

impl Entry {
    fn validate(&self, catalog: &Catalog, tiers: &[String]) -> Result<(), String> {
        self.target.validate(catalog, tiers)?;
        if let Some(helper) = &self.subagent {
            if helper.max > 9_007_199_254_740_991 {
                return Err("The subagent maximum must be a nonnegative safe integer.".into());
            }
            helper.target.validate(catalog, tiers)?;
        }
        Ok(())
    }
}

impl Profile {
    pub(super) fn migrate_routes(&mut self) -> Result<(), String> {
        if let Some(flow) = &mut self.flow {
            flow.migrate(&mut self.cases)?;
        }
        Ok(())
    }

    pub(crate) fn without_flow_options(mut self) -> Self {
        self.flow = None;
        self.orchestrator.subagent = None;
        for case in &mut self.cases {
            case.entry.subagent = None;
            case.validates = None;
            case.depends_on = None;
            case.on_quota = None;
        }
        self
    }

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
            case.entry.validate(catalog, tiers)?;
            if let Some(QuotaPolicy::Fallback { target }) = &case.on_quota {
                target.validate(catalog, tiers)?;
                if target.provider == case.entry.target.provider
                    && target.id == case.entry.target.id
                {
                    return Err(format!(
                        "Choose a different fallback model for '{}'.",
                        case.name
                    ));
                }
            }
        }
        if let Some(flow) = &mut self.flow {
            flow.validate(&mut self.cases)?;
        } else if self.cases.iter().any(|case| case.validates.is_some()) {
            return Err("Validation targets require an agent flow.".into());
        } else if self.cases.iter().any(|case| case.depends_on.is_some()) {
            return Err("Report dependencies require an agent flow.".into());
        } else if self.cases.iter().any(|case| case.on_quota.is_some()) {
            return Err("Quota policies require an agent flow.".into());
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn flow_fixture() -> (Catalog, Value) {
        let catalog: Catalog = serde_json::from_value(json!({"models": [{
            "provider": "local", "id": "fixture", "name": "Fixture", "api": "local",
            "baseUrl": "http://localhost", "contextWindow": 1000, "maxTokens": 100,
            "input": ["text"], "reasoning": false
        }, {
            "provider": "local", "id": "spare", "name": "Spare", "api": "local",
            "baseUrl": "http://localhost", "contextWindow": 1000, "maxTokens": 100,
            "input": ["text"], "reasoning": false
        }]}))
        .unwrap();
        let target = json!({"provider":"local", "id":"fixture", "effort":"off", "speed":"default"});
        let mut orchestrator = target.clone();
        orchestrator["subagent"] =
            json!({"provider":"local", "id":"fixture", "effort":"off", "max":0});
        let mut implement = target.clone();
        implement["name"] = json!("Implement");
        implement["description"] = json!("Implement the work");
        implement["onQuota"] = json!({"kind":"wait"});
        let mut fallback = target.clone();
        fallback["id"] = json!("spare");
        let mut review = target;
        review["name"] = json!("Review");
        review["description"] = json!("Validate the work");
        review["validates"] = json!([" Implement "]);
        review["onQuota"] = json!({"kind":"fallback", "target":fallback});
        let input = json!({"id":"fixture", "name":"Fixture", "orchestrator":orchestrator,
            "cases":[implement, review], "flow":{"stages":[["Implement"], ["Review"]]}});
        (catalog, input)
    }

    #[test]
    fn flow_and_helper_settings_persist_and_validate() {
        let (catalog, input) = flow_fixture();
        let mut profile: Profile = serde_json::from_value(input.clone()).unwrap();
        profile.validate(&catalog, &[]).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(SESSION_FILE);
        write(&path, &profile).unwrap();
        let wire: Value = read(&path).unwrap().unwrap();
        assert_eq!(wire["flow"], input["flow"]);
        assert_eq!(wire["cases"][1]["validates"], json!(["Implement"]));
        assert_eq!(wire["cases"][0]["onQuota"], input["cases"][0]["onQuota"]);
        assert_eq!(wire["cases"][1]["onQuota"], input["cases"][1]["onQuota"]);
        assert!(wire["cases"][0].get("validates").is_none());
        assert!(
            serde_json::to_value(profile.clone().without_flow_options()).unwrap()["cases"][1]
                .get("validates")
                .is_none()
        );
        assert_eq!(wire["orchestrator"]["subagent"]["max"], 0);
        assert_eq!(wire["orchestrator"]["subagent"]["speed"], "default");
        assert!(read::<Profile>(&path).unwrap() == Some(profile));

        for stages in [
            json!([]),
            json!([[]]),
            json!([["Missing"]]),
            json!([["Review"], ["Review"]]),
        ] {
            let mut invalid = input.clone();
            invalid["flow"]["stages"] = stages;
            let mut profile: Profile = serde_json::from_value(invalid).unwrap();
            assert!(profile.validate(&catalog, &[]).is_err());
        }
        for (stages, targets) in [
            (json!([["Implement", "Review"]]), json!(["Implement"])), // same stage
            (json!([["Review"], ["Implement"]]), json!(["Implement"])), // later stage
            (input["flow"]["stages"].clone(), json!(["Unknown"])),
            (input["flow"]["stages"].clone(), json!([])),
            (
                input["flow"]["stages"].clone(),
                json!(["Implement", " Implement "]),
            ),
        ] {
            let mut invalid = input.clone();
            invalid["flow"]["stages"] = stages;
            invalid["cases"][1]["validates"] = targets;
            let mut profile: Profile = serde_json::from_value(invalid.clone()).unwrap();
            assert!(profile.validate(&catalog, &[]).is_err(), "{invalid}");
        }
        let mut no_flow = input.clone();
        no_flow.as_object_mut().unwrap().remove("flow");
        no_flow["cases"][1]
            .as_object_mut()
            .unwrap()
            .remove("validates");
        let mut profile: Profile = serde_json::from_value(no_flow).unwrap();
        assert!(profile.validate(&catalog, &[]).is_err());

        for invalid_target in ["missing", "fixture"] {
            let mut invalid = input.clone();
            invalid["cases"][1]["onQuota"]["target"]["id"] = json!(invalid_target);
            let mut profile: Profile = serde_json::from_value(invalid).unwrap();
            assert!(profile.validate(&catalog, &[]).is_err());
        }
        let mut invalid_helper = input;
        invalid_helper["orchestrator"]["subagent"]["id"] = json!("missing");
        let mut profile: Profile = serde_json::from_value(invalid_helper).unwrap();
        assert!(profile.validate(&catalog, &[]).is_err());
    }

    #[test]
    fn report_dependencies_preserve_explicit_scope() {
        let (catalog, input) = flow_fixture();
        let mut dependent = input.clone();
        dependent["cases"][1]
            .as_object_mut()
            .unwrap()
            .remove("validates");
        dependent["cases"][1]["dependsOn"] = json!([" Implement "]);
        let mut profile: Profile = serde_json::from_value(dependent.clone()).unwrap();
        profile.validate(&catalog, &[]).unwrap();
        assert_eq!(
            serde_json::to_value(&profile).unwrap()["cases"][1]["dependsOn"],
            json!(["Implement"])
        );
        assert!(
            serde_json::to_value(profile.without_flow_options()).unwrap()["cases"][1]
                .get("dependsOn")
                .is_none()
        );

        for (stages, targets) in [
            (json!([["Implement", "Review"]]), json!(["Implement"])),
            (json!([["Review"], ["Implement"]]), json!(["Implement"])),
            (input["flow"]["stages"].clone(), json!(["Unknown"])),
            (
                input["flow"]["stages"].clone(),
                json!(["Implement", " Implement "]),
            ),
        ] {
            let mut invalid = dependent.clone();
            invalid["flow"]["stages"] = stages;
            invalid["cases"][1]["dependsOn"] = targets;
            let mut profile: Profile = serde_json::from_value(invalid.clone()).unwrap();
            assert!(profile.validate(&catalog, &[]).is_err(), "{invalid}");
        }
        dependent["cases"][1]["dependsOn"] = json!([]);
        let mut profile: Profile = serde_json::from_value(dependent.clone()).unwrap();
        profile.validate(&catalog, &[]).unwrap();
        let mut conflicting = dependent.clone();
        conflicting["cases"][1]["validates"] = json!(["Implement"]);
        let mut profile: Profile = serde_json::from_value(conflicting).unwrap();
        assert!(profile.validate(&catalog, &[]).is_err());
        dependent.as_object_mut().unwrap().remove("flow");
        let mut profile: Profile = serde_json::from_value(dependent).unwrap();
        assert_eq!(
            profile.validate(&catalog, &[]).unwrap_err(),
            "Report dependencies require an agent flow."
        );
    }
}
