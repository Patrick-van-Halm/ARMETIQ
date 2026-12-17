use std::{
    collections::HashMap,
    fs,
    io::{ErrorKind, Write},
    path::Path,
    sync::LazyLock,
};

pub(crate) mod agents;
mod switching;
use agents::Profile;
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
    Agent {
        id: String,
    },
    #[serde(rename = "saveAgent")]
    SaveAgent {
        agent: Box<Profile>,
    },
    #[serde(rename = "deleteAgent")]
    DeleteAgent {
        id: String,
    },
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

#[tauri::command]
pub(crate) async fn provider_settings_action(
    host: tauri::State<'_, crate::Host>,
    action: String,
    provider: Option<String>,
) -> Result<Value, String> {
    let host = host.inner().clone();
    crate::run_blocking(move || {
        let session = host.lock()?.active()?.begin_settings()?;
        match action.as_str() {
            "refresh" => session.refresh_models().map(|()| Value::Null),
            "disconnect" => session
                .disconnect_provider(provider.as_deref().ok_or("Choose a provider.")?)
                .map(|()| Value::Null),
            "mcpStatus" => session.mcp_status(),
            _ => Err("Unknown settings action.".into()),
        }
    })
    .await
}

#[derive(Clone, Deserialize, PartialEq, Serialize)]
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
    max_tokens: Option<u64>,
    #[serde(default)]
    reasoning: bool,
    #[serde(default)]
    input: Vec<String>,
    #[serde(default)]
    thinking_level_map: Option<HashMap<String, Value>>,
    #[serde(default)]
    cost: Option<ModelCost>,
}

#[derive(Deserialize, Serialize)]
struct ModelCost {
    input: f64,
    output: f64,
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
    pub(crate) id: String,
    name: String,
    can_connect: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    origin: Option<String>,
    /// When the sign-in expires, for providers that report it (ISO 8601).
    #[serde(default, skip_deserializing, skip_serializing_if = "Option::is_none")]
    pub(crate) login_expires_at: Option<String>,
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
    max_tokens: Option<u64>,
    minimum_context_window: u64,
    context_limit: Option<u64>,
    supports_images: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    cost: Option<ModelCost>,
}

impl PiModel {
    fn choice(self, limits: &Limits, ultrafast_models: &[String]) -> Choice {
        let speeds = supported_speeds(&self, ultrafast_models);
        let efforts = supported_efforts(&self);
        let context_limit = limits.get(&self.key.provider, &self.key.id, self.context_window);
        Choice {
            key: self.key,
            name: self.name,
            speeds,
            efforts,
            context_window: self.context_window,
            max_tokens: self.max_tokens,
            minimum_context_window: context_limits::minimum(self.context_window),
            context_limit,
            supports_images: self.input.iter().any(|input| input == "image"),
            cost: self
                .cost
                .filter(|cost| cost.input > 0.0 || cost.output > 0.0),
        }
    }
}

#[derive(Serialize)]
pub struct Settings {
    agents: Vec<Profile>,
    #[serde(rename = "activeAgentId")]
    active_agent_id: Option<String>,
    skills: Option<Vec<SkillCommand>>,
    models: Vec<Choice>,
    active: Option<ModelId>,
    #[serde(rename = "supportsImages")]
    supports_images: bool,
    #[serde(rename = "activeContextWindow")]
    active_context_window: Option<u64>,
    #[serde(rename = "ultrafastUnverified")]
    ultrafast_unverified: bool,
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
    #[serde(default)]
    ultrafast: Vec<String>,
}

fn mcp_catalog(value: &Value) -> Result<Catalog, String> {
    Catalog::deserialize(value).map_err(|e| format!("Invalid model catalog: {e}"))
}

pub(crate) fn list_models(data: &Path, value: &Value) -> Result<Value, String> {
    let catalog = mcp_catalog(value)?;
    let limits = Limits::load(data)?;
    let choices: Vec<_> = catalog
        .models
        .into_iter()
        .map(|model| model.choice(&limits, &catalog.ultrafast))
        .collect();
    Ok(json!({"models": choices, "nextOffset": value["nextOffset"]}))
}

#[derive(Deserialize)]
struct Levels {
    levels: Vec<String>,
}

static PROFILES_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Adds a profile without an engine session, checking it against a caller-supplied model catalog
/// (`models`: Pi model objects) so it works while a run is active.
pub(crate) fn create_agent(
    app_data: &Path,
    mut agent: Profile,
    value: &Value,
) -> Result<Profile, String> {
    let catalog = mcp_catalog(value)?;
    agent.validate(&catalog, &catalog.ultrafast)?;
    let _guard = PROFILES_LOCK.lock().map_err(|e| e.to_string())?;
    let path = app_data.join("agent-profiles.json");
    let mut profiles: Vec<Profile> = agents::read(&path)?.unwrap_or_default();
    if profiles.iter().any(|p| p.id == agent.id) {
        return Err(format!("An agent with ID '{}' already exists.", agent.id));
    }
    profiles.push(agent.clone());
    agents::write(&path, &profiles)?;
    Ok(agent)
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
        Some(Vec::new())
    };
    let ultrafast_unverified = ultrafast_models.is_none();
    let ultrafast_models = ultrafast_models.unwrap_or_default();
    let profiles_path = app_data.join("agent-profiles.json");
    let selected_path = path.with_file_name(agents::SESSION_FILE);
    let mut profiles: Vec<Profile> = agents::read(&profiles_path)?.unwrap_or_default();
    let mut selected: Option<Profile> = agents::read(&selected_path)?;
    let explicit_profile = matches!(change, Some(Change::Agent { .. }));
    let mut change = match change {
        Some(Change::SaveAgent { agent }) => {
            let mut agent = *agent;
            agent.validate(&catalog, &ultrafast_models)?;
            let _guard = PROFILES_LOCK.lock().map_err(|e| e.to_string())?;
            profiles = agents::read(&profiles_path)?.unwrap_or_default();
            let id = agent.id.clone();
            if let Some(slot) = profiles.iter_mut().find(|p| p.id == id) {
                *slot = agent;
            } else {
                profiles.push(agent);
            }
            agents::write(&profiles_path, &profiles)?;
            None
        }
        Some(Change::DeleteAgent { id }) => {
            let _guard = PROFILES_LOCK.lock().map_err(|e| e.to_string())?;
            profiles = agents::read(&profiles_path)?.unwrap_or_default();
            profiles.retain(|p| p.id != id);
            agents::write(&profiles_path, &profiles)?;
            None
        }
        other => other,
    };
    // Leave the session snapshot untouched so a legacy selection is refreshed below.
    for profile in &mut profiles {
        profile.migrate_routes()?;
    }
    if change.is_none()
        && let Some(previous) = &selected
        // A temporary catalog failure must not erase a saved profile.
        && !(ultrafast_unverified && previous.orchestrator.target.speed == "ultrafast")
    {
        if let Some(profile) = profiles.iter().find(|p| {
            p.id == previous.id
                && p.orchestrator
                    .target
                    .validate(&catalog, &ultrafast_models)
                    .is_ok()
        }) {
            // Pi may have started fresh when reopening an empty conversation.
            let state: PiState = request(&session, "get_state")?;
            let target = &profile.orchestrator.target;
            if profile != previous
                || state.thinking_level != target.effort
                || !state
                    .model
                    .is_some_and(|m| m.key.id == target.id && m.key.provider == target.provider)
            {
                change = Some(Change::Agent {
                    id: profile.id.clone(),
                });
            }
        } else {
            agents::select(&selected_path, None)?;
            selected = None;
        }
    }
    let mut next_profile = None;
    if let Some(Change::Agent { id }) = &change {
        let profile = switching::preflight_profile(
            &profiles,
            id,
            &catalog,
            &ultrafast_models,
            explicit_profile,
        )?;
        let target = &profile.orchestrator.target;
        change = Some(Change::Model {
            provider: target.provider.clone(),
            id: target.id.clone(),
            effort: Some(target.effort.clone()),
            speed: Some(target.speed.clone()),
        });
        next_profile = Some(profile);
    }
    if selected.is_some() && matches!(change, Some(Change::Effort { .. } | Change::Speed { .. })) {
        return Err("Edit the agent to change its effort or speed.".into());
    }
    let mut model_state = None;
    let mut context_saved = false;
    match change {
        Some(Change::Agent { .. } | Change::SaveAgent { .. } | Change::DeleteAgent { .. }) => {
            unreachable!()
        }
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
            let key = ModelId { provider, id };
            model_state = Some(
                switching::Switch {
                    session: &session,
                    catalog: &catalog,
                    limits: &limits,
                    ultrafast_models: &ultrafast_models,
                    selected_path: &selected_path,
                }
                .apply(
                    &key,
                    effort.as_deref(),
                    speed.as_deref(),
                    selected.as_ref(),
                    next_profile.as_ref(),
                )?,
            );
            selected = next_profile;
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
            context_saved = true;
        }
        None => {}
    }

    let state = match model_state {
        Some(state) => state,
        None => switching::read_context(&session, &catalog, &limits, context_saved)?,
    };
    let levels: Levels = request(&session, "get_available_thinking_levels")?;
    let preferred = read_speed(path)?
        .as_deref()
        .map(serde_json::from_slice::<SpeedPreference>)
        .transpose()
        .map_err(|_| "The speed preference is invalid.")?;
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
        ultrafast_unverified,
        agents: profiles,
        active_agent_id: selected.map(|p| p.id),
        skills: session.load_skills().ok(),
        models: catalog
            .models
            .into_iter()
            .map(|model| model.choice(&limits, &ultrafast_models))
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
    write_speed(path, model.key, speed)
}

fn write_speed(path: &Path, key: ModelId, speed: &str) -> Result<(), String> {
    let preference = SpeedPreference {
        key,
        speed: speed.to_owned(),
    };
    let bytes = serde_json::to_vec(&preference).map_err(|err| err.to_string())?;
    save_speed(path, Some(&bytes))
}

fn clear_speed(path: &Path) -> Result<(), String> {
    save_speed(path, None)
}

fn read_speed(path: &Path) -> Result<Option<Vec<u8>>, String> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(None),
        Err(err) => Err(format!("Could not read the speed preference: {err}")),
    }
}

fn save_speed(path: &Path, bytes: Option<&[u8]>) -> Result<(), String> {
    let previous = read_speed(path)?;
    replace_speed(path, bytes).map_err(|err| format!("Could not change speed: {err}"))?;
    if let Err(error) = crate::remote_server::sync_session_file(path) {
        let restore = replace_speed(path, previous.as_deref())
            .map_err(|err| err.to_string())
            .and_then(|()| crate::remote_server::sync_session_file(path));
        let message = format!("Could not sync the speed preference: {error}");
        return Err(match restore {
            Ok(()) => message,
            Err(restore) => format!("{message} Could not restore the previous speed: {restore}"),
        });
    }
    Ok(())
}

fn replace_speed(path: &Path, bytes: Option<&[u8]>) -> std::io::Result<()> {
    if let Some(bytes) = bytes {
        let directory = path.parent().ok_or(ErrorKind::InvalidInput)?;
        let mut file = tempfile::NamedTempFile::new_in(directory)?;
        file.write_all(bytes)?;
        file.persist(path).map_err(|error| error.error)?;
    } else if let Err(error) = fs::remove_file(path)
        && error.kind() != ErrorKind::NotFound
    {
        return Err(error);
    }
    Ok(())
}
