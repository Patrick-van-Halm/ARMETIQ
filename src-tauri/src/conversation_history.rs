//! Desktop history, including transcripts whose original checkout is unavailable.

use std::{
    collections::HashMap,
    fs::{self, File},
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

use crate::{
    mention_sessions::{KnownCheckout, known_checkouts},
    run_blocking,
    session_store::{
        app_data, checkout_key, load_sessions, session_exists, transcript_path, valid_id,
        workspace_sessions,
    },
};

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Origin {
    root: PathBuf,
    main_root: PathBuf,
    stack_name: Option<String>,
}

pub(crate) fn remember_checkout(
    data: &Path,
    root: &Path,
    main_root: &Path,
    stack_name: Option<&str>,
) -> Result<(), String> {
    let dir = workspace_sessions(data, root)?;
    if !dir.is_dir() {
        return Ok(());
    }
    let file = tempfile::NamedTempFile::new_in(&dir).map_err(history_error)?;
    serde_json::to_writer(
        file.as_file(),
        &Origin {
            root: root.into(),
            main_root: main_root.into(),
            stack_name: stack_name.map(str::to_owned),
        },
    )
    .map_err(history_error)?;
    file.persist(dir.join("history-origin.json"))
        .map_err(history_error)?;
    Ok(())
}

fn history_error(error: impl std::fmt::Display) -> String {
    format!("Could not access conversation history: {error}")
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryKey {
    #[serde(skip_serializing_if = "Option::is_none")]
    checkout_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    checkout: Option<PathBuf>,
    id: String,
}

fn valid_checkout_key(key: &str) -> bool {
    key.len() == 64
        && key
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

fn checked_session(data: &Path, key: &HistoryKey) -> Result<PathBuf, String> {
    let key_value = match (&key.checkout_key, &key.checkout) {
        (Some(value), None) if valid_checkout_key(value) => value.clone(),
        (None, Some(checkout)) => checkout_key(checkout)?,
        _ => return Err("Invalid conversation reference.".into()),
    };
    if !valid_id(&key.id) {
        return Err("Invalid conversation reference.".into());
    }
    let checkout = data.join("sessions").join(key_value);
    let dir = checkout.join(&key.id);
    if !session_exists(&checkout) || !session_exists(&dir) {
        return Err("This conversation is no longer available.".into());
    }
    Ok(dir)
}

fn origin(dir: &Path, key: &str) -> Option<Origin> {
    let origin: Origin =
        serde_json::from_slice(&fs::read(dir.join("history-origin.json")).ok()?).ok()?;
    (checkout_key(&origin.root).ok()?.as_str() == key).then_some(origin)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryResult {
    #[serde(flatten)]
    key: HistoryKey,
    title: String,
    root: Option<PathBuf>,
    main_root: Option<PathBuf>,
    stack_name: Option<String>,
    archived: bool,
    available: bool,
    changed_at: u64,
    excerpt: Option<String>,
}

fn read_messages(dir: &Path) -> Vec<(String, String)> {
    let Some(file) = transcript_path(dir).and_then(|path| File::open(path).ok()) else {
        return Vec::new();
    };
    let entries: Vec<Value> = BufReader::new(file)
        .lines()
        .map_while(Result::ok)
        .filter_map(|line| serde_json::from_str(&line).ok())
        .collect();
    let indices: HashMap<_, _> = entries
        .iter()
        .enumerate()
        .filter_map(|(index, entry)| Some((entry["id"].as_str()?, index)))
        .collect();
    let mut branch = Vec::new();
    if let Some(mut index) = entries.iter().rposition(|entry| entry["id"].is_string()) {
        loop {
            branch.push(&entries[index]);
            let Some(parent) = entries[index]["parentId"]
                .as_str()
                .and_then(|id| indices.get(id))
                .copied()
                .filter(|parent| *parent < index)
            else {
                break;
            };
            index = parent;
        }
        branch.reverse();
    } else {
        branch.extend(entries.iter());
    }
    branch
        .into_iter()
        .filter_map(|entry| {
            let message = &entry["message"];
            let role = match message["role"].as_str()? {
                "user" => "You",
                "assistant" => "Assistant",
                _ => return None,
            };
            let content = &message["content"];
            let text = if let Some(text) = content.as_str() {
                text.to_owned()
            } else {
                content
                    .as_array()?
                    .iter()
                    .filter_map(|part| match part["type"].as_str()? {
                        "text" => part["text"].as_str(),
                        "image" => Some("[Image omitted]"),
                        _ => None,
                    })
                    .collect::<Vec<_>>()
                    .join("\n\n")
            };
            (!text.trim().is_empty()).then_some((role.into(), text))
        })
        .collect()
}

fn excerpt(text: &str, query: &str) -> Option<String> {
    let normalized = text.to_lowercase();
    let index = normalized.find(query)?;
    let start = normalized[..index].chars().count().saturating_sub(45);
    let mut chars = text.chars().skip(start);
    let item: String = chars.by_ref().take(170).collect();
    let prefix = if start > 0 { "…" } else { "" };
    let suffix = if chars.next().is_some() { "…" } else { "" };
    Some(format!("{prefix}{item}{suffix}"))
}

fn markdown(dir: &Path) -> String {
    let mut out = format!("# {}\n", title(dir));
    let messages = read_messages(dir);
    if messages.is_empty() {
        out.push_str("\nNo sent messages.\n");
    }
    for (role, text) in messages {
        out.push_str(&format!("\n## {role}\n\n{text}\n"));
    }
    out
}

fn title(dir: &Path) -> String {
    fs::read_to_string(dir.join("manual-title.txt"))
        .or_else(|_| fs::read_to_string(dir.join("title.txt")))
        .ok()
        .map(|title| title.trim().to_owned())
        .filter(|title| !title.is_empty())
        .unwrap_or_else(|| "Untitled conversation".into())
}

#[tauri::command]
pub async fn search_conversations(
    app: AppHandle,
    checkouts: Vec<KnownCheckout>,
    query: String,
    include_content: bool,
) -> Result<Vec<HistoryResult>, String> {
    let data = app_data(&app)?;
    run_blocking(move || search_history(&data, checkouts, &query, include_content)).await
}

fn search_history(
    data: &Path,
    checkouts: Vec<KnownCheckout>,
    query: &str,
    include_content: bool,
) -> Result<Vec<HistoryResult>, String> {
    let query = query.trim().to_lowercase();
    let known: HashMap<_, _> = known_checkouts(data, checkouts)
        .into_iter()
        .filter_map(|entry| Some((checkout_key(&entry.root).ok()?, entry)))
        .collect();
    let dirs = match fs::read_dir(data.join("sessions")) {
        Ok(dirs) => dirs,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(history_error(error)),
    };
    let mut results = Vec::new();
    for entry in dirs.filter_map(Result::ok) {
        let Ok(key) = entry.file_name().into_string() else {
            continue;
        };
        if !valid_checkout_key(&key) || !entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            continue;
        }
        let dir = entry.path();
        let existing = known.get(&key);
        let recorded = origin(&dir, &key);
        let location = existing
            .map(|item| (&item.root, &item.main_root, &item.stack_name))
            .or_else(|| {
                recorded
                    .as_ref()
                    .map(|item| (&item.root, &item.main_root, &item.stack_name))
            });
        let workspace_matches = location.is_some_and(|(root, main, name)| {
            root.to_string_lossy().to_lowercase().contains(&query)
                || main.to_string_lossy().to_lowercase().contains(&query)
                || name
                    .as_ref()
                    .is_some_and(|name| name.to_lowercase().contains(&query))
        });
        for session in load_sessions(&dir)? {
            if session.empty {
                continue;
            }
            let mut hit = None;
            if !(query.is_empty()
                || workspace_matches
                || session.title.to_lowercase().contains(&query)
                || session.id.contains(&query))
            {
                if !include_content {
                    continue;
                }
                hit = read_messages(&dir.join(&session.id))
                    .into_iter()
                    .find_map(|(_, text)| excerpt(&text, &query));
                if hit.is_none() {
                    continue;
                }
            }
            results.push(HistoryResult {
                key: HistoryKey {
                    checkout_key: Some(key.clone()),
                    checkout: None,
                    id: session.id,
                },
                title: session.title,
                root: location.map(|(root, _, _)| root.clone()),
                main_root: location.map(|(_, main, _)| main.clone()),
                stack_name: location.and_then(|(_, _, name)| name.clone()),
                archived: session.archived,
                available: existing.is_some()
                    || recorded
                        .as_ref()
                        .is_some_and(|item| item.root.is_dir() && item.main_root.is_dir()),
                changed_at: session.last_message_at.unwrap_or(session.updated_at),
                excerpt: hit,
            });
        }
    }
    results.sort_by_key(|result| std::cmp::Reverse(result.changed_at));
    Ok(results)
}

#[tauri::command]
pub async fn read_conversation_markdown(app: AppHandle, key: HistoryKey) -> Result<String, String> {
    let data = app_data(&app)?;
    run_blocking(move || Ok(markdown(&checked_session(&data, &key)?))).await
}

pub(crate) fn checked_title(name: &str) -> Result<&str, String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 120 || name.chars().any(char::is_control) {
        return Err("Enter a title of 1–120 characters on one line.".into());
    }
    Ok(name)
}

pub(crate) fn write_title(dir: &Path, name: &str) -> Result<(), String> {
    let mut file = tempfile::NamedTempFile::new_in(dir).map_err(history_error)?;
    file.write_all(name.as_bytes()).map_err(history_error)?;
    file.persist(dir.join("manual-title.txt"))
        .map_err(history_error)?;
    Ok(())
}

#[tauri::command]
pub async fn rename_conversation(
    app: AppHandle,
    key: HistoryKey,
    name: String,
) -> Result<(), String> {
    let data = app_data(&app)?;
    run_blocking(move || {
        let name = checked_title(&name)?;
        write_title(&checked_session(&data, &key)?, name)
    })
    .await
}

#[tauri::command]
pub async fn export_conversations(app: AppHandle, keys: Vec<HistoryKey>) -> Result<bool, String> {
    if keys.is_empty() {
        return Ok(false);
    }
    let data = app_data(&app)?;
    run_blocking(move || {
        let documents = keys
            .iter()
            .map(|key| checked_session(&data, key).map(|dir| markdown(&dir)))
            .collect::<Result<Vec<_>, _>>()?;
        let Some(target) = app
            .dialog()
            .file()
            .add_filter("Markdown", &["md"])
            .set_file_name("Conversations.md")
            .blocking_save_file()
        else {
            return Ok(false);
        };
        let target = target.into_path().map_err(history_error)?;
        let mut file =
            tempfile::NamedTempFile::new_in(target.parent().ok_or("Choose a local file.")?)
                .map_err(history_error)?;
        file.write_all(documents.join("\n---\n\n").as_bytes())
            .map_err(history_error)?;
        file.persist(target).map_err(history_error)?;
        Ok(true)
    })
    .await
}

#[cfg(test)]
#[test]
fn searches_and_exports_the_saved_branch_after_checkout_removal() {
    let data = tempfile::tempdir().unwrap();
    let main = data.path().join("project");
    let checkout = main.join("removed-worktree");
    let id = uuid::Uuid::from_u128(1).to_string();
    let dir = workspace_sessions(data.path(), &checkout).unwrap().join(id);
    fs::create_dir_all(&dir).unwrap();
    remember_checkout(data.path(), &checkout, &main, None).unwrap();
    crate::session_store::archive_session(&dir).unwrap();
    fs::write(dir.join("title.txt"), "Example conversation").unwrap();
    fs::write(dir.join("conversation.jsonl"), concat!(
        "{\"type\":\"session\"}\n",
        "{\"id\":\"a\",\"parentId\":null,\"message\":{\"role\":\"user\",\"content\":\"First question\"}}\n",
        "{\"id\":\"b\",\"parentId\":\"a\",\"message\":{\"role\":\"assistant\",\"content\":\"abandoned branch\"}}\n",
        "{\"id\":\"c\",\"parentId\":\"a\",\"message\":{\"role\":\"assistant\",\"content\":[{\"type\":\"text\",\"text\":\"final branch\"}]}}\n",
    )).unwrap();

    assert!(
        search_history(data.path(), vec![], "final branch", false)
            .unwrap()
            .is_empty()
    );
    assert!(
        search_history(data.path(), vec![], "abandoned branch", true)
            .unwrap()
            .is_empty()
    );
    let results = search_history(data.path(), vec![], "final branch", true).unwrap();
    let [result] = results.as_slice() else {
        panic!("expected one archive match");
    };
    assert!(result.archived && !result.available);
    assert_eq!(result.root.as_deref(), Some(checkout.as_path()));
    assert_eq!(result.excerpt.as_deref(), Some("final branch"));
    let saved = checked_session(data.path(), &result.key).unwrap();
    assert_eq!(
        markdown(&saved),
        "# Example conversation\n\n## You\n\nFirst question\n\n## Assistant\n\nfinal branch\n"
    );
}
