use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, State};

use crate::{
    Host, run_blocking,
    session_store::{app_data, worktrees_directory},
    stack::GroupManagement,
    workspace::{self, WorktreeAction},
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorktreePreview {
    blockers: Vec<SessionBlocker>,
    discarded: Vec<String>,
    discarded_count: usize,
    can_reveal: bool,
    base: Option<String>,
}

#[derive(Serialize)]
struct SessionBlocker {
    checkout: PathBuf,
    id: String,
}

#[tauri::command]
pub(crate) async fn worktree_destination(
    app: AppHandle,
    host: State<'_, Host>,
) -> Result<PathBuf, String> {
    let data = app_data(&app)?;
    let workspace = host.lock()?.workspace()?.clone();
    run_blocking(move || {
        if workspace.stack_name.is_some() {
            Ok(workspace.main_root.join("groups"))
        } else {
            worktrees_directory(&data, &workspace)
        }
    })
    .await
}

#[tauri::command]
pub(crate) async fn inspect_worktree(
    app: AppHandle,
    host: State<'_, Host>,
    root: PathBuf,
    cleanup: bool,
) -> Result<WorktreePreview, String> {
    let host = host.inner().clone();
    let data = app_data(&app)?;
    run_blocking(move || {
        let active = host.lock()?.workspace()?.clone();
        let group = if active.stack_name.is_some() {
            Some(GroupManagement::load(&active, &root)?)
        } else {
            let main = workspace::open_checkout(&active.main_root, &active.main_root)?;
            let action = if cleanup {
                WorktreeAction::Cleanup
            } else {
                WorktreeAction::Delete
            };
            let directory = worktrees_directory(&data, &active)?;
            if !workspace::list_checkouts(&main, &directory)?
                .into_iter()
                .any(|entry| entry.root == root && entry.worktree_action == Some(action))
            {
                return Err(
                    "The checkout has changed. Close this dialog and refresh the worktree list."
                        .into(),
                );
            }
            None
        };
        let mut blockers = Vec::new();
        for (id, session) in &host.lock()?.sessions {
            if !session.one_off
                && session.process.is_open()?
                && match &group {
                    Some(group) => group.uses_checkout(&data, &session.root, &session.main_root)?,
                    None => session.root == root,
                }
            {
                blockers.push(SessionBlocker {
                    checkout: session.root.clone(),
                    id: id.clone(),
                });
            }
        }
        blockers.sort_unstable_by(|a, b| a.id.cmp(&b.id));
        let mut preview = WorktreePreview {
            blockers,
            discarded: Vec::new(),
            discarded_count: 0,
            can_reveal: !cleanup
                && crate::remote_server::ssh_location(&root).is_none()
                && root.is_dir(),
            base: None,
        };
        if group.is_none() && !cleanup {
            let status = workspace::checked_git(
                &root,
                &[
                    "status",
                    "--porcelain",
                    "-z",
                    "--untracked-files=all",
                    "--ignored",
                    "--ignore-submodules=none",
                ],
            )?;
            (preview.discarded, preview.discarded_count) = discarded_paths(&status.stdout);
            preview.base = compare_main(&root, &active.main_root);
        }
        Ok(preview)
    })
    .await
}

fn discarded_paths(output: &[u8]) -> (Vec<String>, usize) {
    let mut entries = output.split(|byte| *byte == 0);
    let mut paths = Vec::new();
    let mut count = 0;
    while let Some(entry) = entries.next().filter(|entry| entry.len() > 3) {
        count += 1;
        let moved = entry[..2].iter().any(|flag| matches!(flag, b'R' | b'C'));
        let source = if moved { entries.next() } else { None };
        if paths.len() < 30 {
            let target = String::from_utf8_lossy(&entry[3..]);
            paths.push(match source {
                Some(source) => format!("{} → {target}", String::from_utf8_lossy(source)),
                None => target.into_owned(),
            });
        }
    }
    (paths, count)
}

fn compare_main(root: &Path, main: &Path) -> Option<String> {
    let commit = workspace::checked_git(main, &["rev-parse", "--verify", "HEAD^{commit}"]).ok()?;
    let commit = std::str::from_utf8(&commit.stdout).ok()?.trim();
    if !(40..=64).contains(&commit.len()) || !commit.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    let counts = workspace::checked_git(
        root,
        &[
            "rev-list",
            "--left-right",
            "--count",
            &format!("{commit}...HEAD"),
        ],
    )
    .ok()?;
    let counts = std::str::from_utf8(&counts.stdout).ok()?;
    let mut counts = counts.split_whitespace().map(str::parse::<u64>);
    let behind = counts.next()?.ok()?;
    let ahead = counts.next()?.ok()?;
    Some(format!(
        "{ahead} ahead, {behind} behind Main ({})",
        &commit[..8]
    ))
}

#[tauri::command]
pub(crate) async fn reveal_worktree(
    app: AppHandle,
    host: State<'_, Host>,
    root: PathBuf,
) -> Result<(), String> {
    let state = host.inner().clone();
    let preview = inspect_worktree(app.clone(), host, root.clone(), false).await?;
    if !preview.can_reveal {
        return Err("This folder can’t be opened in the local file manager.".into());
    }
    // Do not open a stale checkout after a workspace switch during inspection.
    let active = state.lock()?.workspace()?.clone();
    if active.stack_name.is_some() {
        GroupManagement::load(&active, &root)?;
    } else if workspace::open_checkout(&root, &active.main_root)?.main_root != active.main_root {
        return Err("The active workspace has changed.".into());
    }
    let program = if cfg!(windows) {
        let windows =
            std::env::var_os("SystemRoot").ok_or("Windows system directory is unavailable.")?;
        PathBuf::from(windows).join("explorer.exe")
    } else if cfg!(target_os = "macos") {
        PathBuf::from("open")
    } else {
        PathBuf::from("xdg-open")
    };
    std::process::Command::new(program)
        .arg(root)
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("Could not open the file manager: {error}"))
}
