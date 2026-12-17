//! Built-in ARMETIQ MCP tools for non-secret desktop settings and agent profiles.

use serde_json::{Map, Value, json};
use tauri::AppHandle;

use crate::{
    desktop_preferences::{self, PORTABLE},
    model_settings::{self, agents::Profile},
    session_store::app_data,
};

const PROFILES_FILE: &str = "agent-profiles.json";

/// The engine supplies only the selected models and account-eligible speed tiers.
pub(crate) fn call(
    app: &AppHandle,
    name: &str,
    args: Value,
    catalog: &Value,
) -> Result<Value, String> {
    match name {
        "settings_get" => settings_get(app),
        "settings_patch" => settings_patch(app, &args),
        "models_list" => model_settings::list_models(&app_data(app)?, catalog),
        "agents_list" => Ok(json!({"agents": read_profiles(app)?})),
        "agents_create" => agents_create(&app_data(app)?, args, catalog),
        _ => Err(format!("Unknown ARMETIQ tool: {name}")),
    }
}

fn settings_get(app: &AppHandle) -> Result<Value, String> {
    let all = desktop_preferences::load_desktop_preferences(app.clone())?;
    let shown: Map<String, Value> = all
        .into_iter()
        .filter(|(key, _)| PORTABLE.contains(&key.as_str()))
        .map(|(key, value)| (key, Value::String(value)))
        .collect();
    Ok(json!({"settings": shown}))
}

fn text(value: &Value) -> Option<String> {
    match value {
        Value::String(s) => Some(s.clone()),
        Value::Bool(b) => Some(b.to_string()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn settings_patch(app: &AppHandle, args: &Value) -> Result<Value, String> {
    let values = args["values"]
        .as_object()
        .filter(|v| !v.is_empty())
        .ok_or("Provide at least one setting.")?;
    let checked = values
        .iter()
        .map(|(key, raw)| {
            let value = text(raw).ok_or_else(|| format!("Invalid value for '{key}'."))?;
            Ok((key.clone(), value))
        })
        .collect::<Result<_, String>>()?;
    desktop_preferences::patch_portable(app, checked)?;
    settings_get(app)
}

fn read_profiles(app: &AppHandle) -> Result<Vec<Profile>, String> {
    let profiles: Vec<Profile> =
        model_settings::agents::read(&app_data(app)?.join(PROFILES_FILE))?.unwrap_or_default();
    Ok(profiles
        .into_iter()
        .map(Profile::without_flow_options)
        .collect())
}

fn agents_create(data: &std::path::Path, args: Value, catalog: &Value) -> Result<Value, String> {
    let id = args["id"].as_str().unwrap_or("").trim().to_owned();
    if id.is_empty() {
        return Err("Give the agent an ID.".into());
    }
    let mut agent = json!({
        "id": id,
        "name": args["name"],
        "orchestrator": args["orchestrator"],
        "cases": args.get("cases").cloned().unwrap_or_else(|| json!([])),
    });
    let default_speed = |target: &mut Value| {
        if let Some(t) = target.as_object_mut() {
            t.entry("speed").or_insert_with(|| json!("default"));
        }
    };
    default_speed(&mut agent["orchestrator"]);
    if let Some(cases) = agent["cases"].as_array_mut() {
        cases.iter_mut().for_each(default_speed);
    }
    let profile: Profile =
        serde_json::from_value(agent).map_err(|e| format!("Invalid agent: {e}"))?;
    let created = model_settings::create_agent(data, profile.without_flow_options(), catalog)?;
    Ok(json!({"created": created}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_profile_options_and_distinguishes_saved_context_from_output_limits() {
        let data = tempfile::tempdir().unwrap();
        let mut limits = crate::context_limits::Limits::load(data.path()).unwrap();
        limits
            .set("local".into(), "code".into(), Some(64000), 128000)
            .unwrap();
        let catalog = json!({"models": [{
            "provider":"local", "id":"code", "name":"Code", "api":"local",
            "baseUrl":"http://localhost", "contextWindow":128000, "maxTokens":8192,
            "input":["image","text"], "reasoning":true, "thinkingLevelMap":{"high":null}
        }], "nextOffset":10});
        let page = model_settings::list_models(data.path(), &catalog).unwrap();
        let model = &page["models"][0];
        assert_eq!(model["contextWindow"], 128000);
        assert_eq!(model["contextLimit"], 64000);
        assert_eq!(model["maxTokens"], 8192);
        assert_eq!(model["supportsImages"], true);
        assert_eq!(model["efforts"], json!(["off", "minimal", "low", "medium"]));
        assert!(model.get("baseUrl").is_none());
        assert_eq!(page["nextOffset"], 10);
    }

    #[test]
    fn creates_a_valid_profile_without_overwriting_or_accepting_unknown_models() {
        let data = tempfile::tempdir().unwrap();
        let catalog = json!({"models": [{
            "provider":"local", "id":"code", "name":"Code", "api":"local",
            "baseUrl":"http://localhost", "contextWindow":8192
        }]});
        let mut args = json!({"name":"Review","id":"review",
            "orchestrator":{"provider":"local", "id":"code", "effort":"off"}});
        agents_create(data.path(), args.clone(), &catalog).unwrap();
        args["name"] = json!("Replacement");
        assert!(agents_create(data.path(), args.clone(), &catalog).is_err());
        args["id"] = json!("other");
        args["orchestrator"]["id"] = json!("missing");
        assert!(agents_create(data.path(), args, &catalog).is_err());
        let saved: Vec<Value> = model_settings::agents::read(&data.path().join(PROFILES_FILE))
            .unwrap()
            .unwrap();
        assert_eq!(saved.len(), 1);
        assert_eq!(saved[0]["name"], "Review");
        assert_eq!(saved[0]["orchestrator"]["speed"], "default");
    }
}
