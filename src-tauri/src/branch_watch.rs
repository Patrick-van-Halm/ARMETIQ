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
/// Never start a remote member for a background watch.
#[tauri::command]
pub async fn watch_branch(
    app: AppHandle,
    host: State<'_, Host>,
    watch: State<'_, BranchWatch>,
) -> Result<(), String> {
    let workspace = host.lock()?.workspace()?.clone();
    let root = workspace.root.clone();
    let stack = workspace.stack_name.is_some();
    let dirs = run_blocking(move || {
        if stack {
            let mut dirs = Vec::new();
            for (_, target, path) in crate::stack::file_repos(&workspace)? {
                if matches!(target, crate::stack_target::Target::Local)
                    && let Ok(dir) = branch_dirs(PathBuf::from(path))
                {
                    dirs.push(dir);
                }
            }
            Ok(dirs)
        } else if remote_server::ssh_location(&workspace.root).is_none() {
            Ok(vec![branch_dirs(workspace.root)?])
        } else {
            Ok(Vec::new())
        }
    })
    .await?;
    let state = host.lock()?;
    let current = state.workspace()?;
    if current.root != root || current.stack_name.is_some() != stack {
        return Err("The workspace has changed.".into());
    }
    let mut active = watch
        .active
        .lock()
        .map_err(|_| "Branch watch state is unavailable.")?;
    if dirs.is_empty() {
        *active = None;
        return Ok(());
    };
    if active.as_ref().is_some_and(|(watched, _)| *watched == root) {
        return Ok(());
    }
    let payload = root.clone();
    let watched_reftable: Vec<_> = dirs.iter().flat_map(|(_, refs)| refs.clone()).collect();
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
    for (git_dir, refs) in dirs {
        for dir in std::iter::once(git_dir).chain(refs) {
            watcher
                .watch(&dir, RecursiveMode::NonRecursive)
                .map_err(|err| format!("Could not watch {}: {err}", dir.display()))?;
        }
    }
    *active = Some((root, watcher));
    Ok(())
}

fn branch_dirs(root: PathBuf) -> Result<(PathBuf, Vec<PathBuf>), String> {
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
        if state.workspace()?.stack_name.is_some() {
            return Ok(state.workspace()?.branch.clone());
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
