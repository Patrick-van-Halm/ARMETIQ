//! Keeps one idle Pi engine ahead of opening a restored or new session.

use std::{fs, path::Path};

use tauri::{AppHandle, Manager};
use uuid::Uuid;

use crate::{
    Host, HostState, RunningSession, installer,
    runtime::PiProcess,
    session_store::{
        app_data, discard_empty_session_dir, is_unused_session_dir, session_exists,
        session_is_archived, valid_id, workspace_sessions,
    },
    stack,
    workspace::Workspace,
};

pub(crate) struct Spare {
    id: String,
    workspace: Workspace,
    resume: bool,
    session: RunningSession,
}

impl Spare {
    fn serves(&self, workspace: &Workspace, data: &Path) -> bool {
        self.session.root == workspace.root
            && self.session.main_root == workspace.main_root
            && self.workspace.stack_name == workspace.stack_name
            && self.session.process.is_open().unwrap_or(false)
            && !self.session.process.has_stale_agent_pin(data)
    }

    pub(crate) fn dir(&self) -> &Path {
        &self.session.dir
    }

    pub(crate) fn hidden_id(&self) -> Option<&str> {
        (!self.resume).then_some(&self.id)
    }

    pub(crate) fn root(&self) -> &Path {
        &self.session.root
    }

    pub(crate) fn main_root(&self) -> &Path {
        &self.session.main_root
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

/// Moves a matching spare into the running sessions.
pub(crate) fn claim(
    state: &mut HostState,
    workspace: &Workspace,
    resume_id: Option<&str>,
    data: &Path,
) -> Option<String> {
    let spare = state.spare.take_if(|spare| {
        spare.serves(workspace, data)
            && !state.sessions.contains_key(&spare.id)
            && match resume_id {
                Some(id) => spare.resume && spare.id == id,
                None => !spare.resume && is_unused_session_dir(&spare.session.dir),
            }
    })?;
    state.sessions.insert(spare.id.clone(), spare.session);
    Some(spare.id)
}

/// Stops the spare engine and removes its unused session folder.
pub(crate) fn discard(spare: Option<Spare>) {
    if let Some(spare) = spare {
        let unused_dir = (!spare.resume).then(|| spare.session.dir.clone());
        drop(spare);
        if let Some(dir) = unused_dir {
            let _ = discard_empty_session_dir(&dir);
        }
    }
}

pub(crate) fn discard_matching(state: &mut HostState, dir: &Path) {
    discard(state.spare.take_if(|spare| spare.dir() == dir));
}

/// Resolves the saved workspace once when startup prewarming wins the race with the UI.
pub(crate) fn restore_workspace(
    data: &Path,
    spare: Option<&Spare>,
) -> Result<Option<(Workspace, Option<String>)>, String> {
    let restored = match spare.filter(|spare| spare.resume) {
        Some(spare) => Some((spare.workspace.clone(), Some(spare.id.clone()))),
        None => crate::workspace::restore(data)?,
    };
    let Some((workspace, id)) = restored else {
        return Ok(None);
    };
    let storage = workspace_sessions(data, &workspace.root)?;
    let id = id.filter(|id| {
        let dir = storage.join(id);
        valid_id(id) && session_exists(&dir) && matches!(session_is_archived(&dir), Ok(false))
    });
    Ok(Some((workspace, id)))
}

pub(crate) fn warm_restore(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _ = prepare_restore(&app);
    });
}

fn prepare_restore(app: &AppHandle) -> Result<(), String> {
    let host = app.state::<Host>();
    let mut state = host.lock()?;
    if state.workspace.is_some() || state.spare.is_some() {
        return Ok(());
    }
    let data = app_data(app)?;
    if let Some((workspace, id)) = restore_workspace(&data, None)? {
        state.require_workspace_available(&workspace)?;
        // If there is no session to resume, warm the spare that workspace opening would fill.
        state.spare = Some(start(app, &workspace, id)?);
    }
    Ok(())
}

pub(crate) fn invalidate_agent_pins(app: &AppHandle, data: &Path) -> Result<(), String> {
    let host = app.state::<Host>();
    let mut state = host.lock()?;
    let stale = state
        .spare
        .take_if(|spare| spare.session.process.has_stale_agent_pin(data));
    let replace = stale.is_some() && state.workspace.is_some();
    drop(state);
    discard(stale);
    if replace {
        refill(app);
    }
    Ok(())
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
    let data = app_data(app)?;
    let host = app.state::<Host>().inner().clone();
    let mut guard = host.lock()?;
    let state = &mut *guard;
    let stale = state.spare.take_if(|spare| {
        replace
            || !state
                .workspace
                .as_ref()
                .is_some_and(|workspace| !spare.resume && spare.serves(workspace, &data))
    });
    let result = match (&state.spare, &state.workspace) {
        (None, Some(workspace)) => {
            start(app, workspace, None).map(|spare| state.spare = Some(spare))
        }
        _ => Ok(()),
    };
    drop(guard);
    // Stopping an engine can take a moment, so keep the host unlocked meanwhile.
    discard(stale);
    result
}

fn start(
    app: &AppHandle,
    workspace: &Workspace,
    resume_id: Option<String>,
) -> Result<Spare, String> {
    let data = app_data(app)?;
    // Never download the engine in the background; the first session installs it.
    let pi = installer::current_executable(&data)?.ok_or("The Pi engine is not installed.")?;
    let storage = workspace_sessions(&data, &workspace.root)?;
    let resume = resume_id.is_some();
    let id = resume_id.unwrap_or_else(|| Uuid::new_v4().to_string());
    let dir = storage.join(&id);
    if !resume {
        fs::create_dir_all(&storage)
            .and_then(|()| fs::create_dir(&dir))
            .map_err(|err| format!("Could not create desktop session: {err}"))?;
    }
    let process_id = Uuid::new_v4().to_string();
    let process =
        launch(app, &pi, workspace, &dir, resume, &process_id, true).inspect_err(|_| {
            if !resume {
                let _ = fs::remove_dir(&dir);
            }
        })?;
    Ok(Spare {
        id,
        workspace: workspace.clone(),
        resume,
        session: RunningSession {
            root: workspace.root.clone(),
            main_root: workspace.main_root.clone(),
            dir,
            one_off: false,
            process_id,
            process,
        },
    })
}
