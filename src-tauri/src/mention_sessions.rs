//! Saved sessions from every known workspace, for `#` session mentions.

use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use crate::{
    remote_server::ssh_location,
    run_blocking,
    session_store::{app_data, checkout_key, load_sessions, workspace_sessions},
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnownCheckout {
    root: PathBuf,
    main_root: PathBuf,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MentionSession {
    id: String,
    title: String,
    root: PathBuf,
    main_root: PathBuf,
    last_user_message_at: Option<u64>,
}

/// Local managed worktrees, including those older builds created directly in `worktrees`.
fn managed_worktrees(data: &Path, main_root: &Path) -> Vec<PathBuf> {
    if ssh_location(main_root).is_some() {
        return Vec::new();
    }
    let Ok(key) = checkout_key(main_root) else {
        return Vec::new();
    };
    fs::read_dir(data.join("worktrees").join(key))
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
        .map(|entry| entry.path())
        .collect()
}

fn list(data: &Path, known: Vec<KnownCheckout>) -> Vec<MentionSession> {
    let mut checkouts: Vec<(PathBuf, PathBuf)> = Vec::new();
    let mut add = |root: PathBuf, main_root: &Path| {
        if !checkouts.iter().any(|(known, _)| *known == root) {
            checkouts.push((root, main_root.to_path_buf()));
        }
    };
    let mains: Vec<PathBuf> = known.iter().map(|c| c.main_root.clone()).collect();
    for KnownCheckout { root, main_root } in known {
        add(root, &main_root);
    }
    for main_root in mains {
        add(main_root.clone(), &main_root);
        for worktree in managed_worktrees(data, &main_root) {
            add(worktree, &main_root);
        }
    }
    let mut seen = HashSet::new();
    let mut found = Vec::new();
    for (root, main_root) in checkouts {
        let Ok(dir) = workspace_sessions(data, &root) else {
            continue;
        };
        for session in load_sessions(&dir).unwrap_or_default() {
            if session.archived || session.empty || !seen.insert(session.id.clone()) {
                continue;
            }
            found.push(MentionSession {
                id: session.id,
                title: session.title,
                root: root.clone(),
                main_root: main_root.clone(),
                last_user_message_at: session.last_user_message_at.or(Some(session.updated_at)),
            });
        }
    }
    found.sort_by_key(|session| std::cmp::Reverse(session.last_user_message_at));
    found
}

/// Lists unarchived sessions in the given checkouts and their workspaces' managed worktrees,
/// most recent user message first.
#[tauri::command]
pub async fn list_mention_sessions(
    app: AppHandle,
    checkouts: Vec<KnownCheckout>,
) -> Result<Vec<MentionSession>, String> {
    let data = app_data(&app)?;
    run_blocking(move || Ok(list(&data, checkouts))).await
}

#[cfg(test)]
#[test]
fn lists_sessions_across_workspaces_by_last_user_message() {
    let data = tempfile::tempdir().unwrap();
    let id = |n| uuid::Uuid::from_u128(n).hyphenated().to_string();
    let a = PathBuf::from(r"C:\work\a");
    let wsl = PathBuf::from(r"\\wsl.localhost\Ubuntu\home\me\b");
    let worktree = data
        .path()
        .join("worktrees")
        .join(checkout_key(&a).unwrap())
        .join("feature");
    fs::create_dir_all(&worktree).unwrap();
    let write = |root: &Path, n, time: u64, archived: bool| {
        let dir = workspace_sessions(data.path(), root).unwrap().join(id(n));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("title.txt"), format!("Session {n}")).unwrap();
        let line = format!(
            r#"{{"type":"message","message":{{"role":"user","content":"hi","timestamp":{time}}}}}"#
        );
        fs::write(dir.join("log.jsonl"), format!("{line}\n")).unwrap();
        if archived {
            crate::session_store::archive_session(&dir).unwrap();
        }
    };
    write(&a, 1, 100, false);
    write(&wsl, 2, 300, false);
    write(&worktree, 3, 200, false);
    write(&a, 4, 400, true);
    let known = [&a, &wsl]
        .map(|root| KnownCheckout { root: root.clone(), main_root: root.clone() })
        .into();
    let found = list(data.path(), known);
    let ids: Vec<_> = found.iter().map(|session| session.id.clone()).collect();
    assert_eq!(ids, [id(2), id(3), id(1)]);
    assert_eq!(found[1].main_root, a);
    assert_eq!(found[1].root, worktree);
}
