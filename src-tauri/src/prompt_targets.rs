use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::Path,
};

use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, State};

use crate::{
    Host, iterative_prompt, prompt_image, run_blocking,
    runtime::{MAX_PROMPT_BYTES, SettingsSession},
    session_store::{find_session_dir, session_is_archived, transcript_path, valid_id},
    workspace,
};

pub const SESSION_MENTIONS_TAG: &str = "armetiq_session_mentions";

#[tauri::command(async)]
#[expect(
    clippy::too_many_arguments,
    reason = "Tauri passes each prompt option as its own command argument."
)]
pub fn send_prompt(
    app: AppHandle,
    host: State<'_, Host>,
    session_id: String,
    process_id: String,
    message: String,
    steer_id: Option<String>,
    images: Option<Vec<prompt_image::PromptImage>>,
    validation: Option<iterative_prompt::Attempt>,
    allow_day_mention: Option<bool>,
) -> Result<(), String> {
    if message.trim().is_empty() || message.len() > MAX_PROMPT_BYTES {
        return Err("Enter a nonempty prompt no larger than 256 KiB.".into());
    }
    let images = images.unwrap_or_default();
    prompt_image::validate_all(&images)?;
    if validation.is_some() && (steer_id.is_some() || !images.is_empty()) {
        return Err("Loop validation requires a standalone text prompt.".into());
    }
    let mut state = host.lock()?;
    let session = state.session(&session_id, &process_id)?;
    let expanded = if session.one_off {
        None
    } else {
        expand_session_mentions(
            &message,
            &session.dir,
            allow_day_mention == Some(true) && steer_id.is_none() && validation.is_none(),
        )?
    };
    if steer_id.is_none() && !session.one_off {
        crate::engine_restart::refresh_agent_before_prompt(&app, session)?;
    }
    session.process.prompt(
        expanded.as_deref().unwrap_or(&message),
        steer_id.as_deref(),
        &images,
        validation,
    )?;
    if steer_id.is_some() || session.one_off {
        return Ok(());
    }
    if let Ok(mut title) = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(session.dir.join("title.txt"))
    {
        let title_text: String = message
            .trim()
            .lines()
            .next()
            .unwrap_or_default()
            .chars()
            .take(72)
            .collect();
        let _ = title.write_all(title_text.as_bytes());
    }
    Ok(())
}

/// Resolves explicit session mentions without exposing transcripts or their paths.
fn expand_session_mentions(
    message: &str,
    current: &Path,
    allow_day_mention: bool,
) -> Result<Option<String>, String> {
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
    let mut guidance = Vec::new();
    if has_mentions {
        guidance.push("If a #session matters, use read_session. Search first; read only relevant messages or tools.".to_owned());
    }
    if message
        .split_whitespace()
        .any(|token| token == "#yesterday")
    {
        if !allow_day_mention {
            return Err("Send #yesterday directly while the conversation is idle to authorize day analytics.".into());
        }
        let grant = crate::mention_sessions::grant_yesterday(current)?;
        guidance.push(format!(
            "For #yesterday, use read_session with session=\"#yesterday\" and view=\"route\" for day-scoped analytics. A reference does not authorize reading its transcript.\nDay grant: {grant}\n"
        ));
    }
    if guidance.is_empty() {
        return Ok(None);
    }
    Ok(Some(format!(
        "{message}\n\n<{SESSION_MENTIONS_TAG}>{}</{SESSION_MENTIONS_TAG}>",
        guidance.join("\n")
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
        expand_session_mentions("no mentions #1", &current, false),
        Ok(None)
    );
    let text = expand_session_mentions(&format!("see #{}, thanks", id(2)), &current, false)
        .unwrap()
        .unwrap();
    assert!(text.contains("use read_session"));
    assert_eq!(text.matches(&id(2)).count(), 1);
    assert!(!text.contains("log.jsonl"));
    assert!(!text.contains("Private session title"));
    assert!(expand_session_mentions(&format!("#{}", id(3)), &current, false).is_err());
}

#[cfg(test)]
#[test]
fn yesterday_requires_an_exact_user_mention() {
    let fixture = tempfile::tempdir().unwrap();
    let current = fixture.path().join(uuid::Uuid::new_v4().to_string());
    fs::create_dir(&current).unwrap();
    for message in [
        "review yesterday",
        "#yesterday-old",
        "`#yesterday`",
        "#Yesterday",
    ] {
        assert_eq!(expand_session_mentions(message, &current, true), Ok(None));
    }
    assert!(expand_session_mentions("review #yesterday please", &current, false).is_err());
    assert_eq!(fs::read_dir(&current).unwrap().count(), 0);
    let expanded = expand_session_mentions("review #yesterday please", &current, true)
        .unwrap()
        .unwrap();
    let token = expanded
        .split_once("\nDay grant: ")
        .unwrap()
        .1
        .lines()
        .next()
        .unwrap();
    assert!(valid_id(token));
    assert!(current.join(format!(".session-day-{token}.json")).is_file());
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
    let text = expand_session_mentions(&format!("see #{}", id(2)), &current, false).unwrap();
    assert!(text.is_some_and(|text| text.contains("use read_session")));
    assert!(expand_session_mentions(&format!("#{}", id(4)), &current, false).is_err());
}

mod paths;
use paths::{WorkspacePathMatches, find_stack_paths};

#[tauri::command]
pub async fn find_workspace_paths(
    host: State<'_, Host>,
    session_id: String,
    process_id: String,
    query: String,
) -> Result<WorkspacePathMatches, String> {
    let (root, stack) = {
        let mut state = host.lock()?;
        let root = {
            let session = state.session(&session_id, &process_id)?;
            if session.one_off {
                return Ok(WorkspacePathMatches::default());
            }
            session.root.clone()
        };
        let stack = state
            .workspace()
            .ok()
            .filter(|workspace| workspace.root == root && workspace.stack_name.is_some())
            .cloned();
        (root, stack)
    };
    run_blocking(move || {
        let Some(workspace) = stack else {
            let mut matches = WorkspacePathMatches::default();
            matches.paths = workspace::find_paths(&root, &query)?;
            return Ok(matches);
        };
        Ok(find_stack_paths(
            &workspace.main_root,
            crate::stack::file_repos(&workspace)?,
            &query,
        ))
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
#[serde(untagged)]
enum SkillSource {
    File {
        path: String,
    },
    #[serde(skip)]
    Stack,
}

// The coordinator has discovery disabled. Use the same session snapshot as the
// checkout tools, without opening repository-local or remote files here.
pub fn stack_skills(snapshot: &Path) -> Result<Vec<SkillCommand>, String> {
    #[derive(Deserialize)]
    struct Entry {
        name: String,
    }
    let bytes = fs::read(snapshot).map_err(|e| format!("Could not load stack skills: {e}"))?;
    let members: Vec<Vec<Entry>> =
        serde_json::from_slice(&bytes).map_err(|e| format!("Could not parse stack skills: {e}"))?;
    let member_count = members.len();
    let mut repos = std::collections::BTreeMap::<String, Vec<String>>::new();
    for (index, skills) in members.into_iter().enumerate() {
        let number = (index + 1).to_string();
        for skill in skills {
            let enabled = repos.entry(skill.name).or_default();
            if enabled.last() != Some(&number) {
                enabled.push(number.clone());
            }
        }
    }
    Ok(repos
        .into_iter()
        .map(|(name, numbers)| SkillCommand {
            name: format!("skill:{name}"),
            description: if numbers.len() == member_count {
                "Enabled in all repositories".into()
            } else {
                format!("Enabled in repositories: {}", numbers.join(", "))
            },
            source_info: SkillSource::Stack,
        })
        .collect())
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
    if matches!(first.source_info, SkillSource::File { .. })
        && message.starts_with(&format!("/{} ", first.name))
        && matched.clone().next().is_none()
    {
        return Ok(None);
    }
    let mut expanded = String::new();
    for skill in std::iter::once(first).chain(matched) {
        let name = skill.name.strip_prefix("skill:").unwrap_or(&skill.name);
        let SkillSource::File { path } = &skill.source_info else {
            expanded.push_str(&format!(
                "Use read_skill with id {name:?} in the relevant checkout or ask its worker to do so. {}.\n\n",
                skill.description
            ));
            continue;
        };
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
        expanded.push_str(&format!(
            "<skill name=\"{name}\" location=\"{path}\">\nReferences are relative to {}.\n\n{}\n</skill>\n\n",
            base.display(),
            body.trim()
        ));
    }
    expanded.push_str(message);
    Ok(Some(expanded))
}

#[test]
fn stack_skill_mentions_use_only_enabled_checkouts() {
    let dir = tempfile::tempdir().unwrap();
    let snapshot = dir.path().join(crate::tool_settings::STACK_SKILLS);
    fs::write(
        &snapshot,
        r#"[[{"name":"design"}],[],[{"name":"design"},{"name":"review"}]]"#,
    )
    .unwrap();
    let skills = stack_skills(&snapshot).unwrap();
    assert_eq!(skills.len(), 2);
    for (message, repos) in [("Use /skill:design", "1, 3"), ("/skill:review this", "3")] {
        let prompt = expand_inline_skills(message, &skills).unwrap().unwrap();
        assert!(prompt.contains(&format!("repositories: {repos}.")));
        assert!(prompt.ends_with(message));
    }
}
