use crate::{Host, api_map, run_blocking, stack_target::Target};
use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::{
    path::{Component, Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicU64, Ordering},
        mpsc::{self, RecvTimeoutError},
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, State};

pub const CHANGED_EVENT: &str = "api-map-changed";
// Waits for a quiet moment so a save or a branch switch triggers one rescan, not hundreds.
const QUIET: Duration = Duration::from_millis(300);
// Keeps a steady stream of edits from postponing the rescan indefinitely.
const MAX_WAIT: Duration = Duration::from_secs(2);
// Build output, dependencies, and Git's own files never hold the app's routes or calls.
const IGNORED: [&str; 8] = [
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    "vendor",
    ".turbo",
];

static NEXT_ID: AtomicU64 = AtomicU64::new(1);

struct Active {
    id: u64,
    // Dropping the watcher stops it, which also ends its debounce thread.
    _watcher: RecommendedWatcher,
}

/// The API map's file watcher; at most one runs, for the open workspace.
#[derive(Default)]
pub struct ApiMapWatch(Mutex<Option<Active>>);

#[derive(Serialize)]
pub struct WatchStatus {
    id: u64,
    watched: usize,
    /// Repositories on WSL or SSH, which ARMETIQ checks on a timer instead.
    unwatched: Vec<String>,
}

fn relevant(roots: &[PathBuf], path: &Path) -> bool {
    let Some(inside) = roots.iter().find_map(|root| path.strip_prefix(root).ok()) else {
        return false;
    };
    !inside.components().any(|part| {
        matches!(part, Component::Normal(name) if IGNORED.iter().any(|ignored| name == *ignored))
    })
}

fn start(app: AppHandle, id: u64, roots: Vec<PathBuf>) -> Result<RecommendedWatcher, String> {
    let (send, receive) = mpsc::channel::<()>();
    let filter = roots.clone();
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<Event>| {
        // A failed or overflowing watch still means files may have changed.
        let changed = event.map_or(true, |event| {
            !event.kind.is_access() && event.paths.iter().any(|path| relevant(&filter, path))
        });
        if changed {
            let _ = send.send(());
        }
    })
    .map_err(|err| format!("Could not watch files: {err}"))?;
    for root in &roots {
        watcher
            .watch(root, RecursiveMode::Recursive)
            .map_err(|err| format!("Could not watch {}: {err}", root.display()))?;
    }
    thread::spawn(move || {
        while receive.recv().is_ok() {
            let first = Instant::now();
            loop {
                match receive.recv_timeout(QUIET) {
                    Ok(()) if first.elapsed() < MAX_WAIT => {}
                    Ok(()) | Err(RecvTimeoutError::Timeout) => break,
                    Err(RecvTimeoutError::Disconnected) => return,
                }
            }
            let _ = app.emit(CHANGED_EVENT, id);
        }
    });
    Ok(watcher)
}

/// Watches the open workspace's local repositories and emits `api-map-changed` with the watch id.
#[tauri::command]
pub async fn watch_api_map(
    app: AppHandle,
    host: State<'_, Host>,
    watch: State<'_, ApiMapWatch>,
) -> Result<WatchStatus, String> {
    let (workspace, id) = {
        let state = host.lock()?;
        (
            state.workspace()?.clone(),
            NEXT_ID.fetch_add(1, Ordering::Relaxed),
        )
    };
    let root = workspace.root.clone();
    let stack_name = workspace.stack_name.clone();
    let repos = run_blocking(move || api_map::repos(&workspace)).await?;
    let (local, remote): (Vec<_>, Vec<_>) = repos
        .into_iter()
        .partition(|(_, target, _)| matches!(target, Target::Local));
    let roots: Vec<PathBuf> = local.into_iter().map(|(_, _, path)| path.into()).collect();
    let watched = roots.len();
    let watcher = start(app, id, roots)?;
    let state = host.lock()?;
    let current = state.workspace()?;
    if current.root != root
        || current.stack_name != stack_name
        || NEXT_ID.load(Ordering::Relaxed) != id + 1
    {
        return Err("The workspace has changed.".into());
    }
    *watch
        .0
        .lock()
        .map_err(|_| "File watch state is unavailable.")? = Some(Active {
        id,
        _watcher: watcher,
    });
    Ok(WatchStatus {
        id,
        watched,
        unwatched: remote.into_iter().map(|(label, _, _)| label).collect(),
    })
}

/// Stops the watch with this id; a newer watch started by another pane is left running.
#[tauri::command]
pub fn unwatch_api_map(watch: State<'_, ApiMapWatch>, id: u64) -> Result<(), String> {
    let mut active = watch
        .0
        .lock()
        .map_err(|_| "File watch state is unavailable.")?;
    if active.as_ref().is_some_and(|active| active.id == id) {
        *active = None;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ignores_build_output_and_git_inside_the_repository_only() {
        let roots = [PathBuf::from("/work/build/app")];
        assert!(relevant(&roots, Path::new("/work/build/app/src/api.ts")));
        assert!(!relevant(
            &roots,
            Path::new("/work/build/app/node_modules/x/a.js")
        ));
        assert!(!relevant(&roots, Path::new("/work/build/app/.git/index")));
        assert!(!relevant(
            &roots,
            Path::new("/work/build/app/src-tauri/target/a.rs")
        ));
        assert!(!relevant(&roots, Path::new("/elsewhere/a.ts")));
    }
}
