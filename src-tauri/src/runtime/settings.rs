//! Model, provider, and skill requests that run while a session is idle.

use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex, mpsc},
    time::Duration,
};

use serde_json::{Value, json};

use super::{
    AUTH_CANCEL_REQUEST, AUTH_REQUEST, Connection, PROVIDERS_REQUEST, SETTINGS_REQUEST, lock,
    string, write_command,
};

fn valid_argument(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 512
        && id
            .bytes()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, b'-' | b'_' | b'.'))
}

pub struct SettingsSession {
    pub(super) stdin: Arc<Mutex<Option<crate::remote_server::EngineStdin>>>,
    pub(super) connection: Arc<Mutex<Connection>>,
    pub(super) speed: Arc<tempfile::TempDir>,
    pub(super) remote_extension_dir: Option<String>,
    pub(super) speed_file: PathBuf,
}

impl SettingsSession {
    pub fn load_skills(&self) -> Result<Vec<crate::prompt_targets::SkillCommand>, String> {
        let skills = crate::prompt_targets::load_skills(self)?;
        lock(&self.connection)?.skills.clone_from(&skills);
        Ok(skills)
    }

    fn check_auth_extension(&self, names: &[&str]) -> Result<(), String> {
        self.check_extension("provider-auth.js", names)
    }

    fn check_extension(&self, file: &str, names: &[&str]) -> Result<(), String> {
        let list = self.request(json!({"type": "get_commands"}))?;
        let remote_path = self
            .remote_extension_dir
            .as_ref()
            .map(|dir| format!("{dir}/{file}"));
        let local_path = if remote_path.is_none() {
            Some(
                self.speed
                    .path()
                    .join(file)
                    .canonicalize()
                    .map_err(|_| "The required ARMETIQ extension is unavailable.")?,
            )
        } else {
            None
        };
        let commands = list["commands"]
            .as_array()
            .ok_or("The engine did not list its extension commands.")?;
        if !names.iter().all(|name| {
            commands.iter().any(|command| {
                string(command, "name") == *name
                    && string(command, "source") == "extension"
                    && command["sourceInfo"]["path"].as_str().is_some_and(|path| {
                        if let Some(expected) = &remote_path {
                            path == expected
                        } else {
                            Path::new(path)
                                .canonicalize()
                                .is_ok_and(|path| Some(&path) == local_path.as_ref())
                        }
                    })
            })
        }) {
            return Err("The required engine extension is unavailable in this session.".into());
        }
        Ok(())
    }

    pub fn connect_provider(&self, provider: Option<&str>) -> Result<(), String> {
        // The ID becomes a slash-command argument, so keep it to one plain token.
        if provider.is_some_and(|id| !valid_argument(id)) {
            return Err("Invalid provider.".into());
        }
        self.check_auth_extension(&[AUTH_REQUEST, AUTH_CANCEL_REQUEST])?;
        let mut state = lock(&self.connection)?;
        if state.closed || state.busy || !state.dialogs.is_empty() {
            return Err("Wait until the session is idle before connecting a provider.".into());
        }
        let message = provider.map_or_else(
            || "/armetiq-connect".to_owned(),
            |id| format!("/armetiq-connect {id}"),
        );
        write_command(
            &self.stdin,
            &json!({"type": "prompt", "id": AUTH_REQUEST, "message": message}),
        )?;
        state.authenticating = true;
        Ok(())
    }

    pub fn list_providers(&self) -> Result<Value, String> {
        self.settings_probe("/armetiq-providers")
    }

    pub fn refresh_models(&self) -> Result<(), String> {
        self.settings_action("/armetiq-providers refresh")
    }

    pub fn disconnect_provider(&self, provider: &str) -> Result<(), String> {
        if !valid_argument(provider) {
            return Err("Invalid provider.".into());
        }
        self.settings_action(&format!("/armetiq-providers disconnect {provider}"))
    }

    pub fn mcp_status(&self) -> Result<Value, String> {
        self.settings_probe("/armetiq-providers mcp-status")
    }

    fn settings_action(&self, message: &str) -> Result<(), String> {
        let result = self.settings_probe(message)?;
        if result["ok"].as_bool() == Some(true) {
            Ok(())
        } else {
            Err(result["error"]
                .as_str()
                .unwrap_or("Could not complete the settings action.")
                .into())
        }
    }

    fn settings_probe(&self, message: &str) -> Result<Value, String> {
        self.check_auth_extension(&[PROVIDERS_REQUEST])?;
        let (sender, receiver) = mpsc::channel();
        {
            let mut state = lock(&self.connection)?;
            if state.closed || state.busy || !state.dialogs.is_empty() {
                return Err("The session must be idle to check settings.".into());
            }
            state.provider_list = Some(sender);
            write_command(
                &self.stdin,
                &json!({"type": "prompt", "id": PROVIDERS_REQUEST, "message": message}),
            )?;
        }
        receiver
            .recv_timeout(Duration::from_secs(8))
            .map_err(|_| "The settings request timed out.".to_owned())?
    }

    pub fn ultrafast_models(&self) -> Vec<String> {
        let result = self
            .check_extension("model-speed.js", &["armetiq-ultrafast"])
            .and_then(|()| {
                self.request_with_id(
                    |id| json!({"type": "prompt", "message": format!("/armetiq-ultrafast {id}")}),
                )
            });
        result
            .ok()
            .and_then(|models| serde_json::from_value(models).ok())
            .unwrap_or_default()
    }

    /// Asks the engine to read every connected provider's usage again; readings arrive as events.
    pub fn refresh_usage(&self) -> Result<(), String> {
        self.check_extension("provider-usage.js", &["armetiq-usage"])?;
        self.request_with_id(
            |id| json!({"type": "prompt", "message": format!("/armetiq-usage {id}")}),
        )?;
        Ok(())
    }

    /// Spends one banked usage reset and returns `{ ok, message }`.
    pub fn redeem_usage_reset(&self, provider: &str, credit: &str) -> Result<Value, String> {
        // Both become slash-command arguments, so keep each to one plain token.
        let plain = |value: &str| {
            !value.is_empty()
                && value.len() <= 256
                && value
                    .chars()
                    .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | ':'))
        };
        if !plain(provider) || !plain(credit) {
            return Err("Invalid usage reset.".into());
        }
        self.check_extension("provider-usage.js", &["armetiq-usage-reset"])?;
        self.request_with_id(|id| {
            json!({"type": "prompt", "message": format!("/armetiq-usage-reset {id} {provider} {credit}")})
        })
    }

    pub fn apply_context_limit(&self) -> Result<(), String> {
        self.check_extension("model-context.js", &["armetiq-context-limit"])?;
        let applied = self.request_with_id(
            |id| json!({"type": "prompt", "message": format!("/armetiq-context-limit {id}")}),
        )?;
        if applied != true {
            return Err("Pi could not update the active model's context limit.".into());
        }
        Ok(())
    }

    pub fn request(&self, command: Value) -> Result<Value, String> {
        self.request_with_id(|_| command)
    }

    fn request_with_id(&self, command: impl FnOnce(&str) -> Value) -> Result<Value, String> {
        let (sender, receiver) = mpsc::channel();
        let id = format!("{SETTINGS_REQUEST}{}", uuid::Uuid::new_v4());
        let mut command = command(&id);
        command["id"] = Value::String(id.clone());
        {
            let mut state = lock(&self.connection)?;
            if state.closed || state.busy {
                return Err(
                    "The Pi engine disconnected or a run started while changing model settings."
                        .into(),
                );
            }
            state.pending = Some((id, sender));
            write_command(&self.stdin, &command)?;
        }
        receiver
            .recv_timeout(Duration::from_secs(8))
            .map_err(|err| {
                match err {
                    mpsc::RecvTimeoutError::Timeout => "The model settings request timed out.",
                    mpsc::RecvTimeoutError::Disconnected => {
                        "The Pi engine disconnected while loading model settings."
                    }
                }
                .to_owned()
            })?
    }

    pub fn speed_file(&self) -> &Path {
        &self.speed_file
    }
}

impl Drop for SettingsSession {
    fn drop(&mut self) {
        if let Ok(mut state) = lock(&self.connection) {
            state.pending = None;
            state.provider_list = None;
            state.configuring = false;
        }
    }
}
