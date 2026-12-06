use std::{collections::HashMap, fs, io::ErrorKind, path::Path, sync::LazyLock};

use reqwest::Url;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};

use crate::{
    context_limits::{self, Limits},
    prompt_targets::SkillCommand,
    runtime::SettingsSession,
};

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Change {
    Model {
        provider: String,
        id: String,
        #[serde(default)]
        effort: Option<String>,
        #[serde(default)]
        speed: Option<String>,
    },
    Effort {
        level: String,
    },
    Speed {
        speed: String,
    },
    Context {
        provider: String,
        id: String,
        tokens: Option<u64>,
    },
}

#[derive(Deserialize, PartialEq, Serialize)]
struct ModelId {
    provider: String,
    id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PiModel {
    #[serde(flatten)]
    key: ModelId,
    name: String,
    api: String,
    base_url: String,
    context_window: u64,
    #[serde(default)]
    reasoning: bool,
    #[serde(default)]
    input: Vec<String>,
    #[serde(default)]
    thinking_level_map: Option<HashMap<String, Value>>,
}

// Mirrors Pi's documented thinkingLevelMap rules so settings can list efforts without switching models.
fn supported_efforts(model: &PiModel) -> Vec<String> {
    if !model.reasoning {
        return vec!["off".into()];
    }
    ["off", "minimal", "low", "medium", "high", "xhigh", "max"]
        .into_iter()
        .filter(|level| {
            match model
                .thinking_level_map
                .as_ref()
                .and_then(|map| map.get(*level))
            {
                Some(value) => !value.is_null(),
                None => !matches!(*level, "xhigh" | "max"),
            }
        })
        .map(str::to_owned)
        .collect()
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderEntry {
    id: String,
    name: String,
    can_connect: bool,
}

pub fn providers(session: &SettingsSession) -> Result<Vec<ProviderEntry>, String> {
    serde_json::from_value(session.list_providers()?)
        .map_err(|_| "The provider list is invalid.".into())
}

#[derive(Deserialize)]
struct FastRule {
    provider: String,
    api: String,
    origin: String,
    path: Option<String>,
    models: Vec<String>,
    #[serde(default = "default_speeds")]
    speeds: Vec<String>,
}

fn default_speeds() -> Vec<String> {
    vec!["fast".into()]
}

#[derive(Deserialize, Serialize)]
struct SpeedPreference {
    #[serde(flatten)]
    key: ModelId,
    speed: String,
}

static FAST_RULES: LazyLock<Vec<FastRule>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("speed-models.json"))
        .expect("bundled Fast capability catalog")
});

fn configured_speeds(model: &PiModel) -> Vec<String> {
    let Ok(url) = Url::parse(&model.base_url) else {
        return Vec::new();
    };
    let origin = if model.key.provider == "claude-code"
        && model.api == "claude-code-cli"
        && model.base_url == "claude-code://cli"
    {
        model.base_url.clone()
    } else if url.scheme() == "https" && url.username().is_empty() && url.password().is_none() {
        url.origin().ascii_serialization()
    } else {
        return Vec::new();
    };
    FAST_RULES
        .iter()
        .find(|rule| {
            rule.provider == model.key.provider
                && rule.api == model.api
                && rule.origin == origin
                && rule.path.as_deref().is_none_or(|path| {
                    url.path().trim_end_matches('/') == path
                        && url.query().is_none()
                        && url.fragment().is_none()
                })
                && rule.models.contains(&model.key.id)
        })
        .map_or_else(Vec::new, |rule| rule.speeds.clone())
}

fn supported_speeds(model: &PiModel, ultrafast_models: &[String]) -> Vec<String> {
    let mut speeds = configured_speeds(model);
    speeds.retain(|speed| speed != "ultrafast" || ultrafast_models.contains(&model.key.id));
    speeds
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Choice {
    #[serde(flatten)]
    key: ModelId,
    name: String,
    speeds: Vec<String>,
    efforts: Vec<String>,
    context_window: u64,
    minimum_context_window: u64,
    context_limit: Option<u64>,
}

#[derive(Serialize)]
pub struct Settings {
    skills: Option<Vec<SkillCommand>>,
    models: Vec<Choice>,
    active: Option<ModelId>,
    #[serde(rename = "supportsImages")]
    supports_images: bool,
    #[serde(rename = "activeContextWindow")]
    active_context_window: Option<u64>,
    efforts: Vec<String>,
    effort: String,
    speed: String,
}

impl Settings {
    pub fn active_provider(&self) -> Option<&str> {
        self.active.as_ref().map(|model| model.provider.as_str())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PiState {
    model: Option<PiModel>,
    thinking_level: String,
}

#[derive(Deserialize)]
struct Catalog {
    models: Vec<PiModel>,
}

#[derive(Deserialize)]
struct Levels {
    levels: Vec<String>,
}

pub fn load(
    session: SettingsSession,
    change: Option<Change>,
    app_data: &Path,
) -> Result<Settings, String> {
    let path = session.speed_file();
    let mut limits = Limits::load(app_data)?;
    let catalog: Catalog = request(&session, "get_available_models")?;
    let ultrafast_models = if catalog.models.iter().any(|model| {
        configured_speeds(model)
            .iter()
            .any(|speed| speed == "ultrafast")
    }) {
        session.ultrafast_models()
    } else {
        Vec::new()
    };
    match change {
        Some(Change::Model {
            provider,
            id,
            effort,
            speed,
        }) => {
            if provider.trim().is_empty()
                || id.trim().is_empty()
                || provider.len() > 512
                || id.len() > 1024
            {
                return Err("Invalid provider or model.".into());
            }
            if !catalog
                .models
                .iter()
                .any(|model| model.key.provider == provider && model.key.id == id)
            {
                return Err("This model is no longer available.".into());
            }
            // Keep Pi's existing compaction summary and retained messages in this session.
            session.request(json!({"type": "set_model", "provider": provider, "modelId": id}))?;
            // Never carry premium speed to a newly selected model.
            clear_speed(path)?;
            if let Some(level) = effort {
                // A saved default can outlive a model's support for that level.
                let choices: Levels = request(&session, "get_available_thinking_levels")?;
                if choices.levels.contains(&level) {
                    session.request(json!({"type": "set_thinking_level", "level": level}))?;
                }
            }
            if let Some(speed) = speed.filter(|speed| speed != "default") {
                // A saved default can outlive a model's support for that speed.
                let state: PiState = request(&session, "get_state")?;
                if state.model.is_some_and(|model| {
                    supported_speeds(&model, &ultrafast_models).contains(&speed)
                }) {
                    set_speed(&session, path, &speed, &ultrafast_models)?;
                }
            }
        }
        Some(Change::Effort { level }) => {
            let choices: Levels = request(&session, "get_available_thinking_levels")?;
            if !choices.levels.contains(&level) {
                return Err("This model does not support that reasoning effort.".into());
            }
            session.request(json!({"type": "set_thinking_level", "level": level}))?;
        }
        Some(Change::Speed { speed }) => set_speed(&session, path, &speed, &ultrafast_models)?,
        Some(Change::Context {
            provider,
            id,
            tokens,
        }) => {
            let model = catalog
                .models
                .iter()
                .find(|model| model.key.provider == provider && model.key.id == id)
                .ok_or("This model is no longer available.")?;
            limits.set(provider, id, tokens, model.context_window)?;
        }
        None => {}
    }

    let mut state: PiState = request(&session, "get_state")?;
    if let Some((active, model)) = state.model.as_ref().and_then(|active| {
        catalog
            .models
            .iter()
            .find(|model| model.key == active.key)
            .map(|base| (active, base))
    }) {
        let expected = limits
            .get(&model.key.provider, &model.key.id, model.context_window)
            .unwrap_or(model.context_window);
        if active.context_window != expected {
            session.apply_context_limit()?;
            state = request(&session, "get_state")?;
        }
    }
    let levels: Levels = request(&session, "get_available_thinking_levels")?;
    let preferred = match fs::read(path) {
        Ok(contents) => Some(
            serde_json::from_slice::<SpeedPreference>(&contents)
                .map_err(|_| "The speed preference is invalid.")?,
        ),
        Err(err) if err.kind() == ErrorKind::NotFound => None,
        Err(err) => return Err(format!("Could not read the speed preference: {err}")),
    };
    let speed = state
        .model
        .as_ref()
        .zip(preferred.as_ref())
        .filter(|(model, preference)| {
            model.key == preference.key
                && supported_speeds(model, &ultrafast_models).contains(&preference.speed)
        })
        .map_or_else(
            || "default".to_owned(),
            |(_, preference)| preference.speed.clone(),
        );
    Ok(Settings {
        skills: session.load_skills().ok(),
        models: catalog
            .models
            .into_iter()
            .map(|model| {
                let speeds = supported_speeds(&model, &ultrafast_models);
                let efforts = supported_efforts(&model);
                let context_limit =
                    limits.get(&model.key.provider, &model.key.id, model.context_window);
                Choice {
                    key: model.key,
                    name: model.name,
                    speeds,
                    efforts,
                    context_window: model.context_window,
                    minimum_context_window: context_limits::minimum(model.context_window),
                    context_limit,
                }
            })
            .collect(),
        supports_images: state
            .model
            .as_ref()
            .is_some_and(|model| model.input.iter().any(|input| input == "image")),
        active_context_window: state.model.as_ref().map(|model| model.context_window),
        active: state.model.map(|model| model.key),
        efforts: levels.levels,
        effort: state.thinking_level,
        speed,
    })
}

fn request<T: DeserializeOwned>(session: &SettingsSession, kind: &str) -> Result<T, String> {
    let response: Value = session.request(json!({"type": kind}))?;
    serde_json::from_value(response)
        .map_err(|err| format!("Invalid model settings response ({kind}): {err}"))
}

fn set_speed(
    session: &SettingsSession,
    path: &Path,
    speed: &str,
    ultrafast_models: &[String],
) -> Result<(), String> {
    if speed == "default" {
        return clear_speed(path);
    }
    let state: PiState = request(session, "get_state")?;
    let model = state
        .model
        .filter(|model| {
            supported_speeds(model, ultrafast_models)
                .iter()
                .any(|tier| tier == speed)
        })
        .ok_or("This speed is not available for this model and endpoint.")?;
    let preference = SpeedPreference {
        key: model.key,
        speed: speed.to_owned(),
    };
    let directory = path
        .parent()
        .ok_or("The speed preference path is invalid.")?;
    let file = tempfile::NamedTempFile::new_in(directory)
        .map_err(|err| format!("Could not change speed: {err}"))?;
    serde_json::to_writer(file.as_file(), &preference).map_err(|err| err.to_string())?;
    file.persist(path)
        .map_err(|err| format!("Could not change speed: {err}"))?;
    crate::remote_server::sync_session_file(path)
}

fn clear_speed(path: &Path) -> Result<(), String> {
    match fs::remove_file(path) {
        Ok(()) => (),
        Err(err) if err.kind() == ErrorKind::NotFound => (),
        Err(err) => return Err(format!("Could not reset the speed preference: {err}")),
    }
    crate::remote_server::sync_session_file(path)
}
