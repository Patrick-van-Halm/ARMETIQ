use serde_json::{Value, json};

use crate::external_link::valid_https_url as valid_auth_url;

use super::{Connection, string};

pub(super) fn auth_notice(state: &mut Connection, payload: &str) -> Option<Value> {
    if payload.len() > 16 * 1024 {
        return None;
    }
    let update: Value = serde_json::from_str(payload).ok()?;
    let message = update["message"]
        .as_str()
        .filter(|message| message.len() <= 512)?;
    match string(&update, "kind") {
        "result" => Some(finish_auth(state, update["success"].as_bool()?, message)),
        "step" => {
            let path = update["path"].as_array().filter(|path| path.len() <= 2)?;
            if !path.iter().all(|entry| {
                matches!(string(entry, "stage"), "provider" | "method")
                    && entry["label"]
                        .as_str()
                        .is_some_and(|label| !label.is_empty() && label.len() <= 256)
            }) {
                return None;
            }
            state.auth_url = None;
            state.dialogs.clear();
            let event = json!({"type": "host_auth_step", "message": message, "path": path});
            state.auth_step = Some(event.clone());
            state.auth_progress = None;
            Some(event)
        }
        "progress" => {
            if let Some(link) = update["url"].as_str().filter(|link| valid_auth_url(link)) {
                state.auth_url = Some(link.to_owned());
            }
            let code = update["code"]
                .as_str()
                .filter(|code| code.len() <= 64 && code.chars().all(|ch| !ch.is_control()));
            let code = code.or_else(|| state.auth_progress.as_ref()?.get("code")?.as_str());
            let event = json!({"type": "host_auth_progress", "message": message, "url": state.auth_url, "code": code});
            state.auth_progress = Some(event.clone());
            Some(event)
        }
        _ => None,
    }
}

pub(super) fn finish_auth(state: &mut Connection, success: bool, message: &str) -> Value {
    state.authenticating = false;
    state.auth_url = None;
    state.auth_step = None;
    state.auth_progress = None;
    state.dialogs.clear();
    json!({"type": "host_auth_done", "success": success, "message": message})
}
