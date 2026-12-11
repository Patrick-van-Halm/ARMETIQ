//! Keeps the open checkout's branch current when Git switches it outside ARMETIQ, such as in a terminal.
use crate::{Host, remote_server, run_blocking, workspace};
use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use std::{
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
};
use tauri::{AppHandle, Emitter, State};

pub const CHANGED_EVENT: &str = "workspace-branch-changed";

/// Watches the open checkout's Git HEAD; at most one runs.
#[derive(Default)]
pub struct BranchWatch {
    active: Mutex<Option<(PathBuf, RecommendedWatcher)>>,
    branch_read: Arc<AtomicU64>,
}

/// Watches the open checkout's HEAD and emits `workspace-branch-changed` with its root when HEAD moves.
/// Stacks and SSH folders are not watched.
#[tauri::command]
pub async fn watch_branch(
    app: AppHandle,
    host: State<'_, Host>,
    watch: State<'_, BranchWatch>,
) -> Result<(), String> {
    let workspace = host.lock()?.workspace()?.clone();
    let root = workspace.root;
    let stack_name = workspace.stack_name;
    let local = stack_name.is_none() && remote_server::ssh_location(&root).is_none();
    let git_dir = if local {
        let root = root.clone();
        Some(
            run_blocking(move || {
                let git_dir = workspace::git_directory(&root, "--absolute-git-dir")?;
                let mut reftable = Vec::new();
                let refs = git_dir.join("reftable");
                if refs.is_dir() {
                    reftable.push(refs);
                    let common_dir = workspace::git_directory(&root, "--git-common-dir")?;
                    let shared_refs = common_dir.join("reftable");
                    if common_dir != git_dir && shared_refs.is_dir() {
                        reftable.push(shared_refs);
                    }
                }
                Ok((git_dir, reftable))
            })
            .await?,
        )
    } else {
        None
    };
    let state = host.lock()?;
    let current = state.workspace()?;
    if current.root != root || current.stack_name != stack_name {
        return Err("The workspace has changed.".into());
    }
    let mut active = watch
        .active
        .lock()
        .map_err(|_| "Branch watch state is unavailable.")?;
    let Some((git_dir, reftable)) = git_dir else {
        *active = None;
        return Ok(());
    };
    if active.as_ref().is_some_and(|(watched, _)| *watched == root) {
        return Ok(());
    }
    let payload = root.clone();
    let watched_reftable = reftable.clone();
    // Git replaces HEAD by renaming HEAD.lock, so watch its folder rather than the file.
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<Event>| {
        let moved = event.map_or(true, |event| {
            !event.kind.is_access()
                && event.paths.iter().any(|path| {
                    path.file_name().is_some_and(|name| name == "HEAD")
                        || watched_reftable.iter().any(|dir| path.starts_with(dir))
                })
        });
        if moved {
            let _ = app.emit(CHANGED_EVENT, &payload);
        }
    })
    .map_err(|err| format!("Could not watch the Git branch: {err}"))?;
    watcher
        .watch(&git_dir, RecursiveMode::NonRecursive)
        .map_err(|err| format!("Could not watch {}: {err}", git_dir.display()))?;
    for reftable in reftable {
        watcher
            .watch(&reftable, RecursiveMode::NonRecursive)
            .map_err(|err| format!("Could not watch {}: {err}", reftable.display()))?;
    }
    *active = Some((root, watcher));
    Ok(())
}

/// Re-reads the open checkout's branch and records it; `root` guards against a workspace switch.
#[tauri::command]
pub async fn workspace_branch(
    host: State<'_, Host>,
    watch: State<'_, BranchWatch>,
    root: PathBuf,
) -> Result<Option<String>, String> {
    let id = {
        let state = host.lock()?;
        if state.workspace()?.root != root {
            return Err("The workspace has changed.".into());
        }
        watch.branch_read.fetch_add(1, Ordering::Relaxed) + 1
    };
    let host = host.inner().clone();
    let branch_read = watch.branch_read.clone();
    run_blocking(move || {
        let branch = workspace::head_branch(&root)?;
        let mut state = host.lock()?;
        if branch_read.load(Ordering::Relaxed) != id {
            return Err("A newer branch read superseded this one.".into());
        }
        match state
            .workspace
            .as_mut()
            .filter(|workspace| workspace.root == root)
        {
            Some(workspace) => workspace.branch.clone_from(&branch),
            None => return Err("The workspace has changed.".into()),
        }
        Ok(branch)
    })
    .await
}
