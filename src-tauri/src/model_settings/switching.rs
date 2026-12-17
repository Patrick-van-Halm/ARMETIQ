use std::path::Path;

use serde_json::json;

use super::{
    Catalog, Levels, Limits, ModelId, PiState, Profile, SettingsSession, agents, clear_speed,
    request, supported_speeds, write_speed,
};

pub(super) fn preflight_profile(
    profiles: &[Profile],
    id: &str,
    catalog: &Catalog,
    tiers: &[String],
    explicit: bool,
) -> Result<Profile, String> {
    let mut profile = profiles
        .iter()
        .find(|profile| profile.id == id)
        .cloned()
        .ok_or("This agent no longer exists.")?;
    if explicit {
        profile.validate(catalog, tiers)?;
    } else {
        // Refreshing a saved selection should still allow its orchestrator to run.
        profile.orchestrator.target.validate(catalog, tiers)?;
    }
    Ok(profile)
}

pub(super) struct Switch<'a> {
    pub session: &'a SettingsSession,
    pub catalog: &'a Catalog,
    pub limits: &'a Limits,
    pub ultrafast_models: &'a [String],
    pub selected_path: &'a Path,
}

impl Switch<'_> {
    pub(super) fn apply(
        &self,
        key: &ModelId,
        effort: Option<&str>,
        speed: Option<&str>,
        previous: Option<&Profile>,
        next: Option<&Profile>,
    ) -> Result<PiState, String> {
        let session = self.session;
        let mut switched = false;
        let mut apply = || {
            // Keep Pi's existing compaction summary and retained messages in this session.
            session.request(
                json!({"type": "set_model", "provider": key.provider, "modelId": key.id}),
            )?;
            switched = true;
            if previous.is_some() {
                agents::select(self.selected_path, None)?;
            }
            // Never carry premium speed to a newly selected model.
            clear_speed(session.speed_file())?;
            let state: PiState = request(session, "get_state")?;
            if !state.model.as_ref().is_some_and(|model| &model.key == key) {
                return Err("Pi did not select the requested model.".into());
            }
            let applied_effort = if let Some(level) = effort {
                let choices: Levels = request(session, "get_available_thinking_levels")?;
                if choices.levels.iter().any(|choice| choice == level) {
                    session.request(json!({"type": "set_thinking_level", "level": level}))?;
                    Some(level)
                } else if next.is_some() {
                    return Err("The orchestrator no longer supports the configured effort.".into());
                } else {
                    None // Saved defaults can outlive a model's support for that level.
                }
            } else {
                None
            };
            let state = if applied_effort.is_some() {
                request(session, "get_state")?
            } else {
                state
            };
            let state = ensure_context(session, state, self.catalog, self.limits)?;
            let active = state
                .model
                .as_ref()
                .filter(|model| &model.key == key)
                .ok_or("Pi did not select the requested model.")?;
            if next.is_some() && applied_effort.is_some_and(|level| state.thinking_level != level) {
                return Err("Pi did not apply the agent's reasoning effort.".into());
            }
            if let Some(tier) = speed.filter(|tier| *tier != "default") {
                if supported_speeds(active, self.ultrafast_models)
                    .iter()
                    .any(|choice| choice == tier)
                {
                    write_speed(session.speed_file(), key.clone(), tier)?;
                } else if next.is_some() {
                    return Err("The orchestrator no longer supports the configured speed on this endpoint.".into());
                }
            }
            if let Some(profile) = next {
                agents::select(self.selected_path, Some(profile))?;
            }
            Ok(state)
        };
        apply().map_err(|error| self.recover(error, switched, previous, next))
    }

    fn recover(
        &self,
        mut error: String,
        switched: bool,
        previous: Option<&Profile>,
        next: Option<&Profile>,
    ) -> String {
        let actual: Result<PiState, _> = request(self.session, "get_state");
        let previous_matches = previous.is_some_and(|profile| {
            actual.as_ref().is_ok_and(|state| {
                let target = &profile.orchestrator.target;
                state.thinking_level == target.effort
                    && state.model.as_ref().is_some_and(|model| {
                        model.key.provider == target.provider && model.key.id == target.id
                    })
            })
        });
        // Do not let a stale or only partially published profile switch Pi back on reload.
        if ((switched && (previous.is_some() || next.is_some()))
            || (previous.is_some() && !previous_matches))
            && let Err(cleanup) = agents::select(self.selected_path, None)
        {
            error.push_str(&format!(" Could not clear the selected agent: {cleanup}"));
        }
        match actual {
            Ok(state) => {
                if let Some(model) = state.model {
                    error.push_str(&format!(
                        " Pi is using {}/{} at {} effort.",
                        model.key.provider, model.key.id, state.thinking_level
                    ));
                } else {
                    error.push_str(" Pi has no active model.");
                }
            }
            Err(read) => error.push_str(&format!(" Could not read Pi's current model: {read}")),
        }
        error
    }
}

pub(super) fn read_context(
    session: &SettingsSession,
    catalog: &Catalog,
    limits: &Limits,
    saved: bool,
) -> Result<PiState, String> {
    let sync = if saved { limits.sync() } else { Ok(()) };
    let update = request(session, "get_state")
        .and_then(|state| ensure_context(session, state, catalog, limits));
    if !saved {
        // Recovery reads must expose the actual window even if the extension can't apply the cap.
        return update.or_else(|_| request(session, "get_state"));
    }
    let error = match (update, sync) {
        (Ok(state), Ok(())) => return Ok(state),
        (Ok(_), Err(sync)) => format!("SSH sync failed: {sync}"),
        (Err(update), Ok(())) => update,
        (Err(update), Err(sync)) => format!("{update} SSH sync failed: {sync}"),
    };
    let actual: Result<PiState, _> = request(session, "get_state");
    let window = actual
        .ok()
        .and_then(|state| state.model)
        .map_or_else(String::new, |model| {
            format!(
                " Pi reports a {}-token context window for {}/{}.",
                model.context_window, model.key.provider, model.key.id
            )
        });
    Err(format!(
        "The context limit was saved, but the live update failed: {error}{window}"
    ))
}

fn ensure_context(
    session: &SettingsSession,
    state: PiState,
    catalog: &Catalog,
    limits: &Limits,
) -> Result<PiState, String> {
    let Some(active) = &state.model else {
        return Ok(state);
    };
    let Some(base) = catalog.models.iter().find(|model| model.key == active.key) else {
        return Ok(state);
    };
    let expected = limits
        .get(&base.key.provider, &base.key.id, base.context_window)
        .unwrap_or(base.context_window);
    if active.context_window == expected {
        return Ok(state);
    }
    session.apply_context_limit()?;
    let updated: PiState = request(session, "get_state")?;
    let model = updated
        .model
        .as_ref()
        .filter(|model| model.key == active.key)
        .ok_or("The active model changed while applying the context limit.")?;
    if model.context_window != expected {
        return Err(format!(
            "Pi reports a {}-token context window instead of {expected} tokens.",
            model.context_window
        ));
    }
    Ok(updated)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explicit_selection_preflights_unavailable_case_before_switching() {
        let catalog: Catalog = serde_json::from_value(json!({"models": [{
            "provider": "local", "id": "available", "name": "Available", "api": "local",
            "baseUrl": "", "contextWindow": 128000
        }]}))
        .unwrap();
        let profile: Profile = serde_json::from_value(json!({
            "id": "agent", "name": "Agent", "orchestrator": {"provider": "local", "id": "available", "effort": "off"},
            "cases": [{"name": "Review", "description": "Review changes", "provider": "local", "id": "removed", "effort": "off"}]
        })).unwrap();
        let profiles = [profile];
        assert_eq!(
            preflight_profile(&profiles, "agent", &catalog, &[], true)
                .err()
                .as_deref(),
            Some("Model local/removed is no longer available.")
        );
        assert!(preflight_profile(&profiles, "agent", &catalog, &[], false).is_ok());
    }
}
