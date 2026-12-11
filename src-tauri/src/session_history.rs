use std::{
    fs::{self, File},
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};

use serde_json::Value;

const MAX_RECORD_BYTES: usize = 8 * 1024 * 1024;

/// Returns the message time and whether the user sent it.
fn message_time(line: &mut [u8]) -> Option<(u64, bool)> {
    line.reverse();
    let entry: Value = serde_json::from_slice(line).ok()?;
    let message = &entry["message"];
    let user = match message["role"].as_str() {
        Some("user") => true,
        Some("assistant") => false,
        _ => return None,
    };
    if entry["type"] != "message" {
        return None;
    }
    let content = &message["content"];
    let has_text = content.as_str().is_some_and(|text| !text.is_empty())
        || content.as_array().is_some_and(|blocks| {
            blocks.iter().any(|block| {
                block["type"] == "text"
                    && block["text"].as_str().is_some_and(|text| !text.is_empty())
            })
        });
    has_text
        .then(|| message["timestamp"].as_u64())
        .flatten()
        .filter(|time| (1..=8_640_000_000_000_000).contains(time))
        .map(|time| (time, user))
}

#[derive(Default)]
pub struct MessageTimes {
    pub last: Option<u64>,
    pub last_user: Option<u64>,
}

impl MessageTimes {
    fn add(&mut self, (time, user): (u64, bool)) -> bool {
        self.last = self.last.or(Some(time));
        if user {
            self.last_user = Some(time);
        }
        self.last_user.is_some()
    }

    pub fn merge(&mut self, other: Self) {
        self.last = self.last.max(other.last);
        self.last_user = self.last_user.max(other.last_user);
    }
}

pub fn message_times(path: &Path) -> MessageTimes {
    let mut times = MessageTimes::default();
    scan_messages(path, &mut times);
    times
}

fn scan_messages(path: &Path, times: &mut MessageTimes) -> Option<()> {
    let mut file = File::open(path).ok()?;
    let mut cursor = file.seek(SeekFrom::End(0)).ok()?;
    let mut chunk = [0; 8192];
    let mut line = Vec::new();
    // Walk backward so listing sessions doesn't reread every transcript on each update.
    while cursor > 0 {
        let count = cursor.min(chunk.len() as u64) as usize;
        cursor -= count as u64;
        file.seek(SeekFrom::Start(cursor)).ok()?;
        file.read_exact(&mut chunk[..count]).ok()?;
        for &byte in chunk[..count].iter().rev() {
            if byte == b'\n' {
                if !line.is_empty()
                    && line.len() <= MAX_RECORD_BYTES
                    && let Some(message) = message_time(&mut line)
                    && times.add(message)
                {
                    return Some(());
                }
                line.clear();
            } else if line.len() <= MAX_RECORD_BYTES {
                line.push(byte);
            }
        }
    }
    if line.len() <= MAX_RECORD_BYTES
        && let Some(message) = message_time(&mut line)
    {
        times.add(message);
    }
    Some(())
}

#[tauri::command]
pub async fn read_session_preview(
    app: tauri::AppHandle,
    checkout: PathBuf,
    session_id: String,
) -> Result<Vec<Value>, String> {
    use crate::session_store::{app_data, session_exists, valid_id, workspace_sessions};

    crate::run_blocking(move || {
        if !valid_id(&session_id) {
            return Ok(Vec::new());
        }
        let dir = workspace_sessions(&app_data(&app)?, &checkout)?.join(session_id);
        // Archived sessions open read-only until the user types, so they preview too.
        if !session_exists(&dir) {
            return Ok(Vec::new());
        }
        let Ok(entries) = fs::read_dir(&dir) else {
            return Ok(Vec::new());
        };
        let mut logs = entries.filter_map(Result::ok).filter(|file| {
            crate::session_store::is_session_log(&file.path())
                && file.file_type().is_ok_and(|kind| kind.is_file())
        });
        let Some(log) = logs.next().filter(|_| logs.next().is_none()) else {
            // Let Pi choose the authoritative log when there is more than one.
            return Ok(Vec::new());
        };
        Ok(recent_messages(&log.path()).unwrap_or_default())
    })
    .await
}

#[tauri::command]
pub async fn session_transcript_path(
    app: tauri::AppHandle,
    checkout: PathBuf,
    session_id: String,
) -> Result<String, String> {
    use crate::session_store::{app_data, transcript_path, valid_id, workspace_sessions};

    crate::run_blocking(move || {
        if !valid_id(&session_id) {
            return Err("That session ID isn't valid.".into());
        }
        let dir = workspace_sessions(&app_data(&app)?, &checkout)?.join(session_id);
        transcript_path(&dir)
            .ok_or("This session has no saved conversation yet.")?
            .into_os_string()
            .into_string()
            .map_err(|_| "The transcript path isn't valid Unicode.".into())
    })
    .await
}

fn recent_messages(path: &Path) -> Option<Vec<Value>> {
    const MAX_TAIL: u64 = 512 * 1024;
    const MAX_MESSAGES: usize = 48;
    let mut file = File::open(path).ok()?;
    let end = file.seek(SeekFrom::End(0)).ok()?;
    let start = end.saturating_sub(MAX_TAIL);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut bytes = vec![0; (end - start) as usize];
    file.read_exact(&mut bytes).ok()?;
    let tail = if start == 0 {
        &bytes[..]
    } else {
        bytes.splitn(2, |&byte| byte == b'\n').nth(1)?
    };
    let mut messages = Vec::new();
    let mut parent = None;
    for line in tail
        .rsplit(|&byte| byte == b'\n')
        .filter(|line| !line.is_empty())
    {
        let mut entry: Value = serde_json::from_slice(line).ok()?;
        let Some(id) = entry["id"].as_str() else {
            break;
        };
        if parent.as_deref().is_some_and(|parent| parent != id) {
            continue;
        }
        // Follow Pi's parent links rather than showing abandoned branches.
        if entry["type"] == "compaction" {
            break;
        }
        if entry["type"] == "message" {
            messages.push(entry["message"].take());
            if messages.len() == MAX_MESSAGES {
                break;
            }
        }
        parent = entry["parentId"].as_str().map(str::to_owned);
        if parent.is_none() {
            break;
        }
    }
    messages.reverse();
    Some(messages)
}
