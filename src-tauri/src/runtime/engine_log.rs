//! Keeps the end of the engine's stderr and records it in the session transcript when the
//! engine disconnects, so a later look at the session shows why it stopped.

use std::{
    collections::VecDeque,
    fs::{self, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::mpsc::{self, Receiver},
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde_json::{Value, json};

const TAIL_BYTES: usize = 16 * 1024;
const ENTRY_TYPE: &str = "armetiq-engine-exit";

/// Drains stderr so the engine never blocks on a full pipe, and returns its redacted tail on EOF.
pub fn capture(mut stderr: impl Read + Send + 'static) -> Receiver<String> {
    let (sender, receiver) = mpsc::channel();
    thread::spawn(move || {
        let mut tail = VecDeque::with_capacity(TAIL_BYTES);
        let mut chunk = [0u8; 4096];
        while let Ok(count) = stderr.read(&mut chunk) {
            if count == 0 {
                break;
            }
            tail.extend(&chunk[..count]);
            let excess = tail.len().saturating_sub(TAIL_BYTES);
            tail.drain(..excess);
        }
        let bytes: Vec<u8> = tail.into();
        let _ = sender.send(redact(&String::from_utf8_lossy(&bytes)));
    });
    receiver
}

/// Waits briefly for the stderr tail; an engine that is still running gives none.
pub fn tail(receiver: Option<&Receiver<String>>) -> String {
    receiver
        .and_then(|receiver| receiver.recv_timeout(Duration::from_secs(2)).ok())
        .unwrap_or_default()
}

/// Appends a custom entry to the newest session file. Pi keeps custom entries out of the model's
/// context, so the record only serves later troubleshooting.
pub fn record_exit(session_dir: &Path, message: &str, stderr: &str) -> Result<(), String> {
    let Some(file) = newest_session_file(session_dir) else {
        return Ok(());
    };
    let text = fs::read_to_string(&file).map_err(|err| err.to_string())?;
    let parent = text
        .lines()
        .rev()
        .find_map(|line| serde_json::from_str::<Value>(line).ok())
        .and_then(|entry| entry["id"].as_str().map(str::to_owned));
    let mut id = uuid::Uuid::new_v4().simple().to_string();
    id.truncate(8);
    let entry = json!({
        "type": "custom",
        "customType": ENTRY_TYPE,
        "data": {"message": message, "stderr": stderr},
        "id": id,
        "parentId": parent,
        "timestamp": utc_now(),
    });
    let separator = if text.is_empty() || text.ends_with('\n') {
        ""
    } else {
        "\n"
    };
    OpenOptions::new()
        .append(true)
        .open(&file)
        .and_then(|mut out| writeln!(out, "{separator}{entry}"))
        .map_err(|err| err.to_string())
}

fn newest_session_file(dir: &Path) -> Option<PathBuf> {
    fs::read_dir(dir)
        .ok()?
        .flatten()
        .filter(|entry| crate::session_store::is_session_log(&entry.path()))
        .filter_map(|entry| Some((entry.metadata().ok()?.modified().ok()?, entry.path())))
        .max_by_key(|(modified, _)| *modified)
        .map(|(_, path)| path)
}

/// Stderr can contain provider keys or tokens, so likely secrets are masked word by word.
fn redact(text: &str) -> String {
    text.lines()
        .map(|line| {
            let mut masked = false;
            let mut out = Vec::new();
            for word in line.split(' ') {
                let hide = masked || looks_secret(word);
                let lower = word.to_ascii_lowercase();
                masked = lower == "bearer" || lower == "basic" || names_secret(&lower);
                out.push(if hide && !word.is_empty() {
                    "[redacted]"
                } else {
                    word
                });
            }
            out.join(" ")
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn names_secret(word: &str) -> bool {
    let word = word.trim_end_matches([':', '=', '"', '\'']);
    [
        "key",
        "token",
        "secret",
        "password",
        "authorization",
        "cookie",
    ]
    .iter()
    .any(|name| word.ends_with(name))
}

fn looks_secret(word: &str) -> bool {
    let lower = word.to_ascii_lowercase();
    if let Some((name, value)) = lower.split_once(['=', ':'])
        && names_secret(name)
        && !value.trim_matches(['"', '\'']).is_empty()
    {
        return true;
    }
    let core = word.trim_matches(|c: char| !c.is_ascii_alphanumeric());
    let prefixed = [
        "sk-",
        "sk_",
        "ghp_",
        "gho_",
        "github_pat_",
        "xox",
        "AKIA",
        "eyJ",
        "AIza",
    ]
    .iter()
    .any(|prefix| core.starts_with(prefix) && core.len() >= 16);
    let opaque = core.len() >= 32
        && core
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '+' | '/'))
        && core.chars().any(|c| c.is_ascii_digit())
        && core.chars().any(|c| c.is_ascii_alphabetic())
        && !core.contains('/');
    prefixed || opaque
}

fn utc_now() -> String {
    let elapsed = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let secs = elapsed.as_secs();
    let days = (secs / 86_400) as i64;
    let rest = secs % 86_400;
    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        rest / 3_600,
        rest % 3_600 / 60,
        rest % 60,
        elapsed.subsec_millis()
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn masks_likely_secrets() {
        let text = redact(
            "Authorization: Bearer abc123\napi_key=hunter2 sk-ant-0123456789abcdef ok\nError: ECONNRESET at line 42",
        );
        assert_eq!(
            text,
            "Authorization: [redacted] [redacted]\n[redacted] [redacted] ok\nError: ECONNRESET at line 42"
        );
    }

    #[test]
    fn appends_custom_entry_after_last_entry() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("s.jsonl");
        fs::write(
            &file,
            "{\"type\":\"session\",\"id\":\"s\"}\n{\"type\":\"message\",\"id\":\"abcd1234\"}\n",
        )
        .unwrap();
        record_exit(dir.path(), "The Pi engine disconnected.", "boom").unwrap();
        let text = fs::read_to_string(&file).unwrap();
        let last: Value = serde_json::from_str(text.lines().last().unwrap()).unwrap();
        assert_eq!(last["customType"], ENTRY_TYPE);
        assert_eq!(last["parentId"], "abcd1234");
        assert_eq!(last["data"]["stderr"], "boom");
        assert_eq!(last["timestamp"].as_str().unwrap().len(), 24);
    }
}
