use std::{fs, path::Path};

use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::State;

use crate::{
    Host, run_blocking,
    runtime::SettingsSession,
    session_store::{session_exists, session_is_archived, valid_id},
    workspace,
};

pub const SESSION_MENTIONS_TAG: &str = "armetiq_session_mentions";

/// Advertises `#<session-id>` mentions without exposing transcripts or their paths.
pub fn expand_session_mentions(message: &str, current: &Path) -> Result<Option<String>, String> {
    let Some(storage) = current.parent() else {
        return Ok(None);
    };
    let mut ids: Vec<&str> = Vec::new();
    for token in message.split_whitespace() {
        let Some(id) = token.strip_prefix('#') else {
            continue;
        };
        let id = id.trim_end_matches(|c: char| !c.is_ascii_alphanumeric());
        if valid_id(id) && !ids.contains(&id) {
            ids.push(id);
        }
    }
    let mut has_mentions = false;
    for id in ids {
        let dir = storage.join(id);
        if dir == current {
            continue;
        }
        if !session_exists(&dir) || session_is_archived(&dir)? {
            return Err(format!(
                "#{id} isn't an open session in this checkout. Remove the mention or restore the session."
            ));
        }
        let has_log = fs::read_dir(&dir)
            .map_err(|err| format!("Could not read session #{id}: {err}"))?
            .filter_map(Result::ok)
            .any(|entry| {
                entry.path().extension().is_some_and(|ext| ext == "jsonl")
                    && entry.file_type().is_ok_and(|kind| kind.is_file())
            });
        if !has_log {
            return Err(format!("Session #{id} has no saved conversation yet."));
        }
        has_mentions = true;
    }
    if !has_mentions {
        return Ok(None);
    }
    Ok(Some(format!(
        "{message}\n\n<{SESSION_MENTIONS_TAG}>If a #session matters, use read_session. Search first; read only relevant messages or tools.</{SESSION_MENTIONS_TAG}>"
    )))
}

#[cfg(test)]
#[test]
fn session_mentions_list_open_transcripts_only() {
    let fixture = tempfile::tempdir().unwrap();
    let id = |n| uuid::Uuid::from_u128(n).hyphenated().to_string();
    let [current, saved, archived] = [1, 2, 3].map(|n| fixture.path().join(id(n)));
    for dir in [&current, &saved, &archived] {
        fs::create_dir(dir).unwrap();
        fs::write(dir.join("log.jsonl"), "{}").unwrap();
    }
    fs::write(saved.join("title.txt"), "Private session title").unwrap();
    crate::session_store::archive_session(&archived).unwrap();

    assert_eq!(
        expand_session_mentions("no mentions #1", &current),
        Ok(None)
    );
    let text = expand_session_mentions(&format!("see #{}, thanks", id(2)), &current)
        .unwrap()
        .unwrap();
    assert!(text.contains("use read_session"));
    assert_eq!(text.matches(&id(2)).count(), 1);
    assert!(!text.contains("log.jsonl"));
    assert!(!text.contains("Private session title"));
    assert!(expand_session_mentions(&format!("#{}", id(3)), &current).is_err());
}

#[tauri::command]
pub async fn find_workspace_paths(
    host: State<'_, Host>,
    session_id: String,
    process_id: String,
    query: String,
) -> Result<Vec<String>, String> {
    let root = host.lock()?.session(&session_id, &process_id)?.root.clone();
    run_blocking(move || workspace::find_paths(&root, &query)).await
}

#[derive(Clone, Deserialize, Serialize)]
pub struct SkillCommand {
    name: String,
    description: String,
    #[serde(skip_serializing)]
    #[serde(rename = "sourceInfo")]
    source_info: SkillSource,
}

#[derive(Clone, Deserialize)]
struct SkillSource {
    path: String,
}

pub fn load_skills(session: &SettingsSession) -> Result<Vec<SkillCommand>, String> {
    let result = session.request(json!({"type": "get_commands"}))?;
    let commands = result["commands"]
        .as_array()
        .ok_or("The Pi engine did not list its skills.")?;
    Ok(commands
        .iter()
        .filter(|command| command["source"] == "skill")
        .filter_map(|command| serde_json::from_value(command.clone()).ok())
        .collect())
}

pub fn expand_inline_skills(
    message: &str,
    skills: &[SkillCommand],
) -> Result<Option<String>, String> {
    let mut matched = skills.iter().filter(|skill| {
        message
            .split_whitespace()
            .any(|token| token.strip_prefix('/') == Some(&skill.name))
    });
    let Some(first) = matched.next() else {
        return Ok(None);
    };
    // Pi already expands a single leading skill command.
    if message.starts_with(&format!("/{} ", first.name)) && matched.clone().next().is_none() {
        return Ok(None);
    }
    let mut expanded = String::new();
    for skill in std::iter::once(first).chain(matched) {
        let path = &skill.source_info.path;
        let content = fs::read_to_string(path)
            .map_err(|error| format!("Could not load /{}: {error}", skill.name))?;
        let content = content.trim_start_matches('\u{feff}');
        let body = content
            .strip_prefix("---\n")
            .or_else(|| content.strip_prefix("---\r\n"))
            .and_then(|text| {
                text.split_once("\n---\n")
                    .or_else(|| text.split_once("\n---\r\n"))
            })
            .map_or(content, |(_, body)| body);
        let base = Path::new(path).parent().unwrap_or_else(|| Path::new(path));
        let name = skill.name.strip_prefix("skill:").unwrap_or(&skill.name);
        expanded.push_str(&format!(
            "<skill name=\"{name}\" location=\"{path}\">\nReferences are relative to {}.\n\n{}\n</skill>\n\n",
            base.display(),
            body.trim()
        ));
    }
    expanded.push_str(message);
    Ok(Some(expanded))
}
