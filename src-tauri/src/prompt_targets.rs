use std::{fs, path::Path};

use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::State;

use crate::{
    Host, run_blocking,
    runtime::SettingsSession,
    session_store::{find_session_dir, session_is_archived, transcript_path, valid_id},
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
        if storage.join(id) == current {
            continue;
        }
        let Some(dir) = find_session_dir(storage, id).filter(|dir| dir != current) else {
            return Err(format!(
                "#{id} isn't an open session. Remove the mention or restore the session."
            ));
        };
        if session_is_archived(&dir)? {
            return Err(format!(
                "#{id} is archived. Remove the mention or restore the session."
            ));
        }
        if transcript_path(&dir).is_none() {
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

#[cfg(test)]
#[test]
fn session_mentions_find_other_checkouts() {
    let fixture = tempfile::tempdir().unwrap();
    let id = |n| uuid::Uuid::from_u128(n).hyphenated().to_string();
    let current = fixture.path().join("a").join(id(1));
    let other = fixture.path().join("b").join(id(2));
    for dir in [&current, &other] {
        fs::create_dir_all(dir).unwrap();
        fs::write(dir.join("log.jsonl"), "{}").unwrap();
    }
    let text = expand_session_mentions(&format!("see #{}", id(2)), &current).unwrap();
    assert!(text.is_some_and(|text| text.contains("use read_session")));
    assert!(expand_session_mentions(&format!("#{}", id(4)), &current).is_err());
}

#[tauri::command]
pub async fn find_workspace_paths(
    host: State<'_, Host>,
    session_id: String,
    process_id: String,
    query: String,
) -> Result<Vec<String>, String> {
    let (root, stack) = {
        let mut state = host.lock()?;
        let root = {
            let session = state.session(&session_id, &process_id)?;
            if session.one_off {
                return Ok(Vec::new());
            }
            session.root.clone()
        };
        (root, state.workspace().ok().cloned())
    };
    run_blocking(move || {
        let Some(workspace) = stack.filter(|workspace| workspace.stack_name.is_some()) else {
            return workspace::find_paths(&root, &query);
        };
        let mut matches = Vec::new();
        for (label, member_root) in crate::stack::member_roots(&workspace)? {
            let member_query = query.strip_prefix(&format!("{label}/")).unwrap_or_else(|| {
                if label.starts_with(&query) {
                    ""
                } else {
                    &query
                }
            });
            let query_lower = query.to_lowercase();
            let label_lower = label.to_lowercase();
            if query_lower.is_empty()
                || label_lower.starts_with(&query_lower)
                || label_lower.contains(&query_lower)
            {
                let rank = if query_lower.is_empty() || label_lower.starts_with(&query_lower) {
                    0
                } else {
                    1
                };
                matches.push((rank, format!("{label}/")));
            }
            for path in workspace::find_paths(&member_root, member_query)? {
                let full = format!("{label}/{path}");
                let lower = full.to_lowercase();
                let rank = if query_lower.is_empty() || lower.starts_with(&query_lower) {
                    0
                } else if lower.contains(&query_lower) {
                    1
                } else {
                    continue;
                };
                matches.push((rank, full));
            }
        }
        matches.sort_unstable();
        matches.dedup();
        Ok(matches.into_iter().take(12).map(|(_, path)| path).collect())
    })
    .await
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
