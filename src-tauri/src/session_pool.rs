//! Keeps one muted Pi engine started for the next new session in the current checkout.

use std::{fs, path::Path};

use tauri::{AppHandle, Manager};
use uuid::Uuid;

use crate::{
    Host, HostState, RunningSession, installer,
    runtime::PiProcess,
    session_store::{
        app_data, discard_empty_session_dir, is_unused_session_dir, workspace_sessions,
    },
    stack,
    workspace::Workspace,
};

pub(crate) struct Spare {
    id: String,
    stack_name: Option<String>,
    session: RunningSession,
}

impl Spare {
    fn serves(&self, workspace: &Workspace) -> bool {
        self.session.root == workspace.root
            && self.session.main_root == workspace.main_root
            && self.stack_name == workspace.stack_name
            && self.session.process.is_open().unwrap_or(false)
    }

    pub(crate) fn dir(&self) -> &Path {
        &self.session.dir
    }

    pub(crate) fn id(&self) -> &str {
        &self.id
    }

    pub(crate) fn root(&self) -> &Path {
        &self.session.root
    }
}

/// Starts the Pi engine for a checkout session. A muted engine stays silent until it is replayed.
pub(crate) fn launch(
    app: &AppHandle,
    pi: &Path,
    workspace: &Workspace,
    session_dir: &Path,
    resume: bool,
    process_id: &str,
    muted: bool,
) -> Result<PiProcess, String> {
    let checkout = (&*workspace.root, session_dir, resume, &*workspace.main_root);
    if workspace.stack_name.is_some() {
        PiProcess::start_stack(
            pi,
            checkout,
            app.clone(),
            process_id.to_owned(),
            &stack::manifest(workspace),
            muted,
        )
    } else {
        PiProcess::start(
            pi,
            Some(checkout),
            app.clone(),
            process_id.to_owned(),
            muted,
        )
    }
}

/// Moves the spare into the running sessions when it serves this checkout.
pub(crate) fn claim(state: &mut HostState, workspace: &Workspace) -> Option<String> {
    let spare = state
        .spare
        .take_if(|spare| spare.serves(workspace) && is_unused_session_dir(&spare.session.dir))?;
    state.sessions.insert(spare.id.clone(), spare.session);
    Some(spare.id)
}

/// Stops the spare engine and removes its unused session folder.
pub(crate) fn discard(spare: Option<Spare>) {
    if let Some(spare) = spare {
        let dir = spare.session.dir.clone();
        drop(spare);
        let _ = discard_empty_session_dir(&dir);
    }
}

/// Replaces a spare that no longer matches the open checkout, in the background.
pub(crate) fn refill(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _ = fill(&app, false);
    });
}

/// Replaces the spare after settings that apply only at engine startup change.
pub(crate) fn reset(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _ = fill(&app, true);
    });
}

fn fill(app: &AppHandle, replace: bool) -> Result<(), String> {
    let host = app.state::<Host>().inner().clone();
    let mut guard = host.lock()?;
    let state = &mut *guard;
    let stale = state.spare.take_if(|spare| {
        replace
            || !state
                .workspace
                .as_ref()
                .is_some_and(|workspace| spare.serves(workspace))
    });
    let result = match (&state.spare, &state.workspace) {
        (None, Some(workspace)) => start(app, workspace).map(|spare| state.spare = Some(spare)),
        _ => Ok(()),
    };
    drop(guard);
    // Stopping an engine can take a moment, so keep the host unlocked meanwhile.
    discard(stale);
    result
}

fn start(app: &AppHandle, workspace: &Workspace) -> Result<Spare, String> {
    let data = app_data(app)?;
    // Never download the engine in the background; the first session installs it.
    let pi = installer::current_executable(&data)?.ok_or("The Pi engine is not installed.")?;
    let storage = workspace_sessions(&data, &workspace.root)?;
    let id = Uuid::new_v4().to_string();
    let dir = storage.join(&id);
    fs::create_dir_all(&storage)
        .and_then(|()| fs::create_dir(&dir))
        .map_err(|err| format!("Could not create desktop session: {err}"))?;
    let process_id = Uuid::new_v4().to_string();
    let process =
        launch(app, &pi, workspace, &dir, false, &process_id, true).inspect_err(|_| {
            let _ = fs::remove_dir(&dir);
        })?;
    Ok(Spare {
        id,
        stack_name: workspace.stack_name.clone(),
        session: RunningSession {
            root: workspace.root.clone(),
            main_root: workspace.main_root.clone(),
            dir,
            process_id,
            process,
        },
    })
}
