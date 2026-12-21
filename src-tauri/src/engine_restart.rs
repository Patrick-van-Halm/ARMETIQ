//! Refreshes running Pi sessions for engine or remote agent updates once each is idle.

use std::{path::Path, time::Duration};

use serde_json::json;
use tauri::{AppHandle, Manager};

use crate::{Host, RunningSession, app_data, installer, runtime::PiProcess, session_pool};

fn restart_workspace_session(
    session: &mut RunningSession,
    app: &AppHandle,
    executable: &Path,
    preserve_model: bool,
) -> Result<Option<()>, String> {
    session.process.restart_when_idle(
        executable,
        Some((&session.root, &session.dir, true, &session.main_root)),
        app,
        &session.process_id,
        preserve_model,
    )
}

/// Selection can change after the update has already skipped this session.
pub(crate) fn refresh_agent_before_prompt(
    app: &AppHandle,
    session: &mut RunningSession,
) -> Result<(), String> {
    let data = app_data(app)?;
    if !session.process.needs_agent_restart(&data, None) {
        return Ok(());
    }
    let executable =
        installer::current_executable(&data)?.ok_or("The Pi engine is not installed.")?;
    restart_workspace_session(session, app, &executable, true)?.ok_or_else(|| {
        "Wait for the session to become idle before using the updated provider.".into()
    })
}

pub(crate) fn preserve_model_selection(
    previous: &PiProcess,
    next: &PiProcess,
) -> Result<(), String> {
    // Normal replay restores the last *sent* model. This is a live engine replacement, so
    // carry over any newer selection before allowing the pending prompt to use this engine.
    let target = previous
        .begin_settings()?
        .request(json!({"type": "get_state"}))?;
    let settings = next.begin_settings()?;
    restore_model_selection(&target, |command| settings.request(command))
}

fn restore_model_selection(
    target: &serde_json::Value,
    mut request: impl FnMut(serde_json::Value) -> Result<serde_json::Value, String>,
) -> Result<(), String> {
    let (Some(provider), Some(model)) = (
        target["model"]["provider"].as_str(),
        target["model"]["id"].as_str(),
    ) else {
        return Ok(());
    };
    let matches_model = |state: &serde_json::Value| {
        state["model"]["provider"] == provider && state["model"]["id"] == model
    };
    let mut state = request(json!({"type": "get_state"}))?;
    if !matches_model(&state) {
        request(json!({"type": "set_model", "provider": provider, "modelId": model}))?;
        state = request(json!({"type": "get_state"}))?;
    }
    let effort = &target["thinkingLevel"];
    if effort.is_string() && &state["thinkingLevel"] != effort {
        request(json!({"type": "set_thinking_level", "level": effort}))?;
        state = request(json!({"type": "get_state"}))?;
    }
    if !matches_model(&state) || &state["thinkingLevel"] != effort {
        return Err("The updated Pi engine could not preserve the current model settings.".into());
    }
    Ok(())
}

/// No provider filter means the Pi executable changed. Returns how many could not switch.
pub(crate) fn restart_sessions(
    app: &AppHandle,
    executable: &Path,
    providers: Option<&[&str]>,
) -> Result<usize, String> {
    let data = app_data(app)?;
    if providers.is_some() {
        session_pool::invalidate_agent_pins(app, &data)?;
    } else {
        session_pool::reset(app);
    }
    let affected = |session: &RunningSession| {
        !session.one_off
            && providers.is_none_or(|ids| session.process.needs_agent_restart(&data, Some(ids)))
    };
    let host = app.state::<Host>();
    let (mut sessions, mut setup) = {
        let state = host.lock()?;
        (
            state
                .sessions
                .iter()
                .filter(|(_, session)| affected(session))
                .map(|(id, session)| (id.clone(), session.process_id.clone()))
                .collect::<Vec<_>>(),
            state
                .provider_setup
                .as_ref()
                .filter(|_| providers.is_none())
                .map(|(id, _)| id.clone()),
        )
    };
    let mut failures = 0;
    while !sessions.is_empty() || setup.is_some() {
        for index in (0..sessions.len()).rev() {
            let (id, expected) = &sessions[index];
            let mut state = host.lock()?;
            let Some(session) = state
                .sessions
                .get_mut(id)
                .filter(|session| &session.process_id == expected && affected(session))
            else {
                sessions.swap_remove(index);
                continue;
            };
            match restart_workspace_session(session, app, executable, providers.is_some()) {
                Ok(None) => {}
                result => {
                    failures += usize::from(result.is_err());
                    sessions.swap_remove(index);
                }
            }
        }
        if let Some(expected) = &setup {
            let mut state = host.lock()?;
            let result = match state.provider_setup.as_mut() {
                Some((id, process)) if id == expected => {
                    process.restart_when_idle(executable, None, app, expected, false)
                }
                _ => Ok(Some(())),
            };
            if !matches!(result, Ok(None)) {
                failures += usize::from(result.is_err());
                setup = None;
            }
        }
        if !sessions.is_empty() || setup.is_some() {
            std::thread::sleep(Duration::from_millis(250));
        }
    }
    Ok(failures)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stale_remote_agent_restart_preserves_the_unsent_model_and_effort() {
        let target = json!({"model": {"provider": "claude-code", "id": "selected"}, "thinkingLevel": "high"});
        let mut candidate = json!({"model": {"provider": "openai-codex", "id": "previous"}, "thinkingLevel": "medium"});
        let restore = |candidate: &mut serde_json::Value, reject_effort: bool| {
            restore_model_selection(&target, |command| match command["type"].as_str() {
                Some("get_state") => Ok(candidate.clone()),
                Some("set_model") => {
                    candidate["model"] =
                        json!({"provider": command["provider"], "id": command["modelId"]});
                    Ok(json!(null))
                }
                Some("set_thinking_level") => {
                    if !reject_effort {
                        candidate["thinkingLevel"] = command["level"].clone();
                    }
                    Ok(json!(null))
                }
                _ => panic!("a model restore must not dispatch the prompt"),
            })
        };
        restore(&mut candidate, false).unwrap();
        assert_eq!(candidate, target);
        candidate["thinkingLevel"] = json!("medium");
        assert!(restore(&mut candidate, true).is_err());
    }
}
