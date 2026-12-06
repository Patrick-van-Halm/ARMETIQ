//! Run telemetry kept beside each session's conversation log as `<log>.telemetry.jsonl`.
//!
//! Rows are appended as snapshots; a later line with the same `id` replaces an earlier one.
//! The first line is never a Pi session header, so Pi does not mistake the file for a session.

use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

use serde::Serialize;
use serde_json::Value;

use crate::session_store::{app_data, transcript_path, valid_id};

const SUFFIX: &str = ".telemetry.jsonl";

pub(crate) fn is_telemetry_file(path: &Path) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.ends_with(SUFFIX))
}

/// Session folders in every checkout's session storage, with their IDs.
fn session_dirs(data: &Path) -> impl Iterator<Item = (String, PathBuf)> {
    fs::read_dir(data.join("sessions"))
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
        .filter_map(|checkout| fs::read_dir(checkout.path()).ok())
        .flatten()
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let id = entry
                .file_name()
                .into_string()
                .ok()
                .filter(|id| valid_id(id))?;
            entry.file_type().ok()?.is_dir().then(|| (id, entry.path()))
        })
}

fn telemetry_files(dir: &Path) -> Vec<PathBuf> {
    fs::read_dir(dir)
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
        .filter(|entry| {
            is_telemetry_file(&entry.path()) && entry.file_type().is_ok_and(|kind| kind.is_file())
        })
        .map(|entry| entry.path())
        .collect()
}

fn telemetry_path(log: &Path) -> Option<PathBuf> {
    let stem = log.file_stem()?.to_str()?;
    Some(log.with_file_name(format!("{stem}{SUFFIX}")))
}

/// Appends rows beside the session log. Returns `false` while Pi has not written the log yet,
/// so the caller can keep the rows and retry.
#[tauri::command]
pub async fn append_session_telemetry(
    app: tauri::AppHandle,
    session_id: String,
    rows: Vec<Value>,
) -> Result<bool, String> {
    crate::run_blocking(move || {
        if !valid_id(&session_id) {
            return Err("That session ID isn't valid.".into());
        }
        let Some(file) = session_dirs(&app_data(&app)?)
            .find(|(id, _)| *id == session_id)
            .and_then(|(_, dir)| transcript_path(&dir))
            .and_then(|log| telemetry_path(&log))
        else {
            return Ok(false);
        };
        // Serializing each object escapes any newline, so each row stays on one line.
        let text: String = rows
            .iter()
            .filter(|row| row.is_object())
            .map(|row| format!("{row}\n"))
            .collect();
        OpenOptions::new()
            .create(true)
            .append(true)
            .open(&file)
            .and_then(|mut out| out.write_all(text.as_bytes()))
            .map_err(|err| format!("Could not save run telemetry: {err}"))?;
        Ok(true)
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionTelemetry {
    session_id: String,
    updated_at: u64,
    rows: Vec<Value>,
}

#[tauri::command]
pub async fn load_session_telemetry(
    app: tauri::AppHandle,
) -> Result<Vec<SessionTelemetry>, String> {
    crate::run_blocking(move || {
        let mut sessions = Vec::new();
        for (session_id, dir) in session_dirs(&app_data(&app)?) {
            let files = telemetry_files(&dir);
            if files.is_empty() {
                continue;
            }
            let updated_at = files
                .iter()
                .filter_map(|file| fs::metadata(file).ok()?.modified().ok())
                .max()
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |time| time.as_millis().min(u64::MAX as u128) as u64);
            let rows = files
                .iter()
                .filter_map(|file| fs::read_to_string(file).ok())
                .flat_map(|text| {
                    text.lines()
                        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
                        .filter(Value::is_object)
                        .collect::<Vec<_>>()
                })
                .collect();
            sessions.push(SessionTelemetry {
                session_id,
                updated_at,
                rows,
            });
        }
        Ok(sessions)
    })
    .await
}

#[tauri::command]
pub async fn clear_session_telemetry(app: tauri::AppHandle) -> Result<(), String> {
    crate::run_blocking(move || {
        let mut failed = None;
        for (_, dir) in session_dirs(&app_data(&app)?) {
            for file in telemetry_files(&dir) {
                if let Err(err) = fs::remove_file(&file) {
                    failed.get_or_insert(format!("Could not delete run telemetry: {err}"));
                }
            }
        }
        failed.map_or(Ok(()), Err)
    })
    .await
}

#[cfg(test)]
#[test]
fn telemetry_sits_beside_the_log_and_is_not_a_log() {
    let dir = tempfile::tempdir().unwrap();
    let log = dir.path().join("2026-12-06_abc.jsonl");
    fs::write(&log, "{\"type\":\"session\"}\n").unwrap();
    let telemetry = telemetry_path(&log).unwrap();
    assert_eq!(telemetry, dir.path().join("2026-12-06_abc.telemetry.jsonl"));
    fs::write(&telemetry, "{}\n").unwrap();
    assert!(is_telemetry_file(&telemetry));
    assert_eq!(transcript_path(dir.path()), Some(log));
}
