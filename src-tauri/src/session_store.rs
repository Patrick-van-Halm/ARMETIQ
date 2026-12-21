use std::{
    fs::{self, OpenOptions},
    io,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;

use crate::{Host, SessionSummary, run_blocking, session_pool::Spare, workspace::Workspace};

pub(crate) fn app_data(app: &AppHandle) -> Result<PathBuf, String> {
    // Let off-screen development checks use throwaway history and preferences.
    #[cfg(debug_assertions)]
    if std::env::var_os("ARMETIQ_BACKGROUND_WINDOW").is_some()
        && let Some(sandbox) = std::env::var_os("ARMETIQ_UI_TEST_DATA")
    {
        let path = PathBuf::from(sandbox);
        if !path.is_absolute() || !path.starts_with(std::env::temp_dir()) {
            return Err("The test profile must be in the temporary directory.".into());
        }
        return Ok(path);
    }
    app.path()
        .app_data_dir()
        .map_err(|err| format!("Could not locate desktop app data: {err}"))
}

pub(crate) fn valid_id(id: &str) -> bool {
    Uuid::parse_str(id).is_ok_and(|uuid| uuid.hyphenated().to_string() == id)
}

pub(crate) fn session_exists(dir: &Path) -> bool {
    fs::symlink_metadata(dir).is_ok_and(|metadata| metadata.file_type().is_dir())
}

/// Finds a session folder in `storage` or, failing that, in another checkout's session storage.
pub(crate) fn find_session_dir(storage: &Path, id: &str) -> Option<PathBuf> {
    let local = storage.join(id);
    if session_exists(&local) {
        return Some(local);
    }
    fs::read_dir(storage.parent()?)
        .ok()?
        .filter_map(Result::ok)
        .map(|checkout| checkout.path().join(id))
        .find(|dir| session_exists(dir))
}

/// Whether `path` is a Pi conversation log rather than ARMETIQ's run telemetry beside it.
pub(crate) fn is_session_log(path: &Path) -> bool {
    path.extension().is_some_and(|ext| ext == "jsonl")
        && !crate::session_telemetry::is_telemetry_file(path)
}

/// The most recently written conversation log in a session folder.
pub(crate) fn transcript_path(dir: &Path) -> Option<PathBuf> {
    fs::read_dir(dir)
        .ok()?
        .filter_map(Result::ok)
        .filter(|entry| {
            is_session_log(&entry.path()) && entry.file_type().is_ok_and(|kind| kind.is_file())
        })
        .max_by_key(|entry| {
            let modified = entry.metadata().and_then(|meta| meta.modified()).ok();
            (modified, entry.path())
        })
        .map(|entry| entry.path())
}

pub(crate) fn checkout_key(root: &Path) -> Result<String, String> {
    let path = root.to_str().ok_or("Checkout path is not valid Unicode.")?;
    Ok(format!("{:x}", Sha256::digest(path.as_bytes())))
}

pub(crate) fn worktrees_directory(data: &Path, workspace: &Workspace) -> Result<PathBuf, String> {
    let key = checkout_key(&workspace.main_root)?;
    if crate::remote_server::ssh_location(&workspace.main_root).is_some() {
        return crate::remote_server::ssh_worktrees::worktrees_directory(
            &workspace.main_root,
            &key,
        );
    }
    if let Some((distro, _)) = crate::remote_server::wsl_location(&workspace.main_root) {
        let output = crate::remote_folders::wsl_command(&distro)?
            .args(["sh", "-c", "printf %s \"$HOME\""])
            .output()
            .map_err(|error| format!("Could not find the WSL home folder: {error}"))?;
        let home = std::str::from_utf8(&output.stdout)
            .ok()
            .filter(|home| output.status.success() && home.starts_with('/'))
            .ok_or("Could not find the WSL home folder.")?;
        let home = home.trim_start_matches('/').replace('/', "\\");
        return Ok(PathBuf::from(format!(r"\\wsl.localhost\{distro}\{home}"))
            .join(".armetiq-server")
            .join("worktrees")
            .join(key));
    }
    Ok(data.join("worktrees").join(key))
}

pub(crate) fn workspace_sessions(app_data: &Path, root: &Path) -> Result<PathBuf, String> {
    Ok(app_data.join("sessions").join(checkout_key(root)?))
}

pub(crate) fn archive_marker(dir: &Path) -> PathBuf {
    dir.join(".archived")
}

pub(crate) fn archive_session(dir: &Path) -> io::Result<()> {
    match OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(archive_marker(dir))
    {
        Ok(_) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Ok(()),
        Err(error) => Err(error),
    }
}

pub(crate) fn archive_conversations(dir: &Path) -> io::Result<()> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    for entry in entries {
        let entry = entry?;
        if entry.file_type()?.is_dir() && entry.file_name().to_str().is_some_and(valid_id) {
            archive_session(&entry.path())?;
        }
    }
    Ok(())
}

#[cfg(test)]
#[test]
fn archiving_checkout_conversations_preserves_history() {
    let fixture = tempfile::tempdir().unwrap();
    let checkout = fixture.path().join("checkout");
    archive_conversations(&checkout).unwrap();
    let saved = checkout.join(Uuid::new_v4().to_string());
    let other = checkout.join("not-a-session");
    fs::create_dir_all(&saved).unwrap();
    fs::create_dir(&other).unwrap();
    fs::write(saved.join("title.txt"), "Saved conversation").unwrap();

    archive_conversations(&checkout).unwrap();
    archive_conversations(&checkout).unwrap();

    let sessions = load_sessions(&checkout).unwrap();
    assert_eq!(sessions.len(), 1);
    assert!(sessions[0].archived);
    assert_eq!(sessions[0].title, "Saved conversation");
    assert!(!archive_marker(&other).exists());
}

#[cfg(test)]
#[test]
fn draft_survives_pruning_and_manual_name_takes_precedence() {
    let dir = tempfile::tempdir().unwrap();
    let session = dir.path().join(Uuid::new_v4().to_string());
    fs::create_dir(&session).unwrap();
    fs::write(session.join("composer.json"), r#"{"draft":"not sent"}"#).unwrap();
    prune_unused_sessions(dir.path(), |_| false);
    let list = load_sessions(dir.path()).unwrap();
    assert_eq!(list.len(), 1);
    assert!(!list[0].empty);
    assert_eq!(list[0].title, "Unsent draft");
    fs::write(session.join("manual-title.txt"), "My own name").unwrap();
    fs::write(session.join("title.txt"), "Generated later").unwrap();
    assert_eq!(load_sessions(dir.path()).unwrap()[0].title, "My own name");
}

#[cfg(test)]
#[test]
fn pruning_removes_only_unused_session_folders() {
    let fixture = tempfile::tempdir().unwrap();
    let unused = fixture.path().join(Uuid::new_v4().to_string());
    let used = fixture.path().join(Uuid::new_v4().to_string());
    let archived = fixture.path().join(Uuid::new_v4().to_string());
    for dir in [&unused, &used, &archived] {
        fs::create_dir(dir).unwrap();
    }
    fs::write(unused.join("model-speed.json"), "{}").unwrap();
    fs::write(used.join("history.jsonl"), "chat").unwrap();
    archive_session(&archived).unwrap();
    assert!(is_unused_session_dir(&unused));
    assert!(!is_unused_session_dir(&used));

    let removed = prune_unused_sessions(fixture.path(), |_| false);
    assert_eq!(removed, [unused.file_name().unwrap().to_string_lossy()]);

    assert!(!unused.exists());
    assert!(used.join("history.jsonl").exists());
    assert!(archived.exists());
}

/// True when a session folder holds nothing a user could lose.
pub(crate) fn is_unused_session_dir(dir: &Path) -> bool {
    fs::read_dir(dir).is_ok_and(|entries| {
        entries.into_iter().all(|entry| {
            entry.is_ok_and(|entry| {
                entry.file_name() == "model-speed.json"
                    && entry.file_type().is_ok_and(|kind| kind.is_file())
            })
        })
    })
}

/// Removes empty session folders left behind by sessions that are no longer running.
pub(crate) fn prune_unused_sessions(dir: &Path, running: impl Fn(&Path) -> bool) -> Vec<String> {
    let mut removed = Vec::new();
    let Ok(entries) = fs::read_dir(dir) else {
        return removed;
    };
    for entry in entries.filter_map(Result::ok) {
        let path = entry.path();
        let is_session = entry.file_name().to_str().is_some_and(valid_id)
            && entry.file_type().is_ok_and(|kind| kind.is_dir());
        if is_session && !running(&path) {
            // Best effort: a folder that gained history is left alone.
            if matches!(discard_empty_session_dir(&path), Ok(true)) {
                removed.push(entry.file_name().to_string_lossy().into_owned());
            }
        }
    }
    removed
}

pub(crate) fn discard_empty_session_dir(dir: &Path) -> io::Result<bool> {
    let mut preferences = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry.file_name();
        if (name != "model-speed.json" && name != crate::model_settings::agents::SESSION_FILE)
            || !entry.file_type()?.is_file()
        {
            return Ok(false);
        }
        preferences.push(entry.path());
    }
    for path in preferences {
        fs::remove_file(path)?;
    }
    // Do not recurse: a new history file must make removal fail safely.
    fs::remove_dir(dir)?;
    Ok(true)
}

#[cfg(test)]
#[test]
fn discarding_empty_session_keeps_history_and_removes_unused_storage() {
    let fixture = tempfile::tempdir().unwrap();
    let unused = fixture.path().join("unused");
    let used = fixture.path().join("used");
    for dir in [&unused, &used] {
        fs::create_dir(dir).unwrap();
        fs::write(dir.join("model-speed.json"), "{}").unwrap();
        fs::write(dir.join("agent-profile.json"), "{}").unwrap();
    }
    let log = used.join("history.jsonl");
    fs::write(&log, "existing chat").unwrap();

    assert!(discard_empty_session_dir(&unused).unwrap());
    assert!(!unused.exists());
    assert!(!discard_empty_session_dir(&used).unwrap());
    assert_eq!(fs::read_to_string(log).unwrap(), "existing chat");
    assert!(used.join("model-speed.json").exists());
    assert!(used.join("agent-profile.json").exists());
}

pub(crate) fn session_is_archived(dir: &Path) -> Result<bool, String> {
    archive_marker(dir)
        .try_exists()
        .map_err(|err| format!("Could not read session archive status: {err}"))
}

/// Read one checkout's saved summaries without switching workspaces or pruning history.
#[tauri::command]
pub(crate) async fn list_checkout_sessions(
    app: AppHandle,
    host: State<'_, Host>,
    checkout: PathBuf,
) -> Result<Vec<SessionSummary>, String> {
    let host = host.inner().clone();
    let data = app_data(&app)?;
    run_blocking(move || {
        let dir = workspace_sessions(&data, &checkout)?;
        let sessions = load_sessions(&dir)?;
        // Sample after the read so a spare created during the scan stays hidden too.
        let hidden_id = host
            .lock()?
            .spare
            .as_ref()
            .and_then(Spare::hidden_id)
            .map(str::to_owned);
        Ok(visible_sessions(sessions, hidden_id.as_deref()))
    })
    .await
}

/// The pre-started session stays hidden until it is opened.
pub(crate) fn visible_sessions(
    mut sessions: Vec<SessionSummary>,
    hidden_id: Option<&str>,
) -> Vec<SessionSummary> {
    sessions.retain(|session| hidden_id != Some(session.id.as_str()));
    sessions
}

pub(crate) fn load_sessions(dir: &Path) -> Result<Vec<SessionSummary>, String> {
    let dirs = match fs::read_dir(dir) {
        Ok(dirs) => dirs,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("Could not list desktop sessions: {error}")),
    };
    let mut sessions = Vec::new();
    for entry in dirs.filter_map(Result::ok) {
        if !entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            continue;
        }
        let Ok(id) = entry.file_name().into_string() else {
            continue;
        };
        if !valid_id(&id) {
            continue;
        }
        let path = entry.path();
        let mut times = crate::session_history::MessageTimes::default();
        let logs: Vec<SystemTime> = fs::read_dir(&path)
            .ok()
            .into_iter()
            .flatten()
            .filter_map(Result::ok)
            .filter(|file| is_session_log(&file.path()))
            .filter_map(|file| {
                let metadata = file.metadata().ok()?;
                if metadata.is_file() {
                    times.merge(crate::session_history::message_times(&file.path()));
                }
                metadata.modified().ok()
            })
            .collect();
        // A session folder exists from the moment it opens; these markers mean it was used.
        let draft = path.join("composer.json").is_file();
        let empty = logs.is_empty() && !draft && !path.join("title.txt").exists();
        let updated = logs
            .into_iter()
            .max()
            .or_else(|| entry.metadata().ok()?.modified().ok())
            .unwrap_or(SystemTime::UNIX_EPOCH);
        let updated_at = updated
            .duration_since(UNIX_EPOCH)
            .map_or(0, |time| time.as_millis().min(u64::MAX as u128) as u64);
        let title = fs::read_to_string(path.join("manual-title.txt"))
            .or_else(|_| fs::read_to_string(path.join("title.txt")))
            .ok()
            .filter(|text| !text.trim().is_empty())
            .unwrap_or_else(|| {
                if draft && times.last.is_none() {
                    "Unsent draft"
                } else if empty {
                    "New session"
                } else {
                    "Untitled session"
                }
                .into()
            });
        sessions.push(SessionSummary {
            id,
            title,
            updated_at,
            last_message_at: times.last,
            last_user_message_at: times.last_user,
            empty,
            archived: session_is_archived(&path)?,
        });
    }
    sessions.sort_by_key(|session| std::cmp::Reverse(session.updated_at));
    Ok(sessions)
}
