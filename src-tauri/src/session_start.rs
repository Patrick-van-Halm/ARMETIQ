use std::{fs, path::PathBuf};

use serde::Serialize;
use tauri::{AppHandle, State};
use uuid::Uuid;

use crate::{
    Host, RunningSession, installer, run_blocking,
    runtime::PiProcess,
    select_checkout, session_pool,
    session_store::{
        app_data, is_unused_session_dir, session_exists, valid_id, workspace_sessions,
    },
    workspace::{self, Workspace},
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SessionStart {
    id: String,
    process_id: String,
    workspace: Option<Workspace>,
}

#[tauri::command]
pub(crate) async fn start_session(
    app: AppHandle,
    host: State<'_, Host>,
    session_id: Option<String>,
    checkout: Option<PathBuf>,
    known_process_id: Option<String>,
) -> Result<SessionStart, String> {
    let host = host.inner().clone();
    let pool = app.clone();
    let started = run_blocking(move || {
        let mut state = host.lock()?;
        let current = state.workspace()?;
        let workspace = match checkout {
            Some(root) if root != current.root => {
                state.require_checkout_available(&root)?;
                select_checkout(&root, current)?
            }
            _ => current.clone(),
        };
        state.require_workspace_available(&workspace)?;
        let data = app_data(&app)?;
        let storage = workspace_sessions(&data, &workspace.root)?;
        let (id, resume) = match session_id {
            Some(id) if valid_id(&id) => (id, true),
            Some(_) => return Err("Invalid session ID.".into()),
            // Reuse a running session in this checkout that was opened but never used.
            None => match state.sessions.iter().find(|(id, session)| {
                session.root == workspace.root
                    && state.active.as_ref() != Some(*id)
                    && session.process.is_open().unwrap_or(false)
                    && !session.process.has_stale_agent_pin(&data)
                    && is_unused_session_dir(&session.dir)
            }) {
                Some((id, _)) => (id.clone(), true),
                None => match session_pool::claim(&mut state, &workspace, None, &data) {
                    Some(id) => (id, true),
                    None => (Uuid::new_v4().to_string(), false),
                },
            },
        };
        let session_dir = storage.join(&id);
        if resume && !session_exists(&session_dir) {
            return Err(
                "This session does not belong to the current checkout or has been removed.".into(),
            );
        }
        session_pool::claim(&mut state, &workspace, Some(&id), &data);
        if let Some(session) = state.sessions.get(&id) {
            if session.dir != session_dir {
                return Err("This session ID is already in use in another checkout.".into());
            }
            if session.process.is_open()? {
                let process_id = session.process_id.clone();
                if known_process_id.as_ref() != Some(&process_id) {
                    session.process.replay_session()?;
                }
                workspace::remember(&data, &workspace, Some(&id))?;
                state.workspace = Some(workspace.clone());
                state.active = Some(id.clone());
                state.provider_setup = None;
                return Ok(SessionStart {
                    id,
                    process_id,
                    workspace: Some(workspace),
                });
            }
            state.sessions.remove(&id);
        }
        let pi = installer::ensure_installed(&data)?;
        if !resume {
            fs::create_dir_all(&storage)
                .map_err(|err| format!("Could not create desktop session storage: {err}"))?;
            fs::create_dir(&session_dir)
                .map_err(|err| format!("Could not create desktop session: {err}"))?;
        }
        let process_id = Uuid::new_v4().to_string();
        let start = || -> Result<PiProcess, String> {
            let process = session_pool::launch(
                &app,
                &pi,
                &workspace,
                &session_dir,
                resume,
                &process_id,
                false,
            )?;
            workspace::remember(&data, &workspace, Some(&id))?;
            Ok(process)
        };
        let process = start().inspect_err(|_| {
            if !resume {
                let _ = fs::remove_dir(&session_dir);
            }
        })?;
        crate::conversation_history::remember_checkout(
            &data,
            &workspace.root,
            &workspace.main_root,
            workspace.stack_name.as_deref(),
        )?;
        state.sessions.insert(
            id.clone(),
            RunningSession {
                root: workspace.root.clone(),
                main_root: workspace.main_root.clone(),
                dir: session_dir,
                one_off: false,
                process_id: process_id.clone(),
                process,
            },
        );
        state.workspace = Some(workspace.clone());
        state.active = Some(id.clone());
        state.provider_setup = None;
        Ok(SessionStart {
            id,
            process_id,
            workspace: Some(workspace),
        })
    })
    .await?;
    // Start the engine for the next new session while this one is in use.
    session_pool::refill(&pool);
    Ok(started)
}

#[tauri::command]
pub(crate) async fn close_one_off_session(
    host: State<'_, Host>,
    session_id: String,
) -> Result<(), String> {
    let host = host.inner().clone();
    run_blocking(move || {
        let mut state = host.lock()?;
        let session = state
            .sessions
            .get(&session_id)
            .filter(|session| session.one_off)
            .ok_or("This one-off session is no longer available.")?;
        if !session.process.can_close()? {
            return Err("Wait for the one-off session to finish before closing it.".into());
        }
        if state.active.as_ref() == Some(&session_id) {
            state.active = None;
        }
        let session = state.sessions.remove(&session_id);
        drop(state);
        drop(session);
        Ok(())
    })
    .await
}

#[tauri::command]
pub(crate) async fn start_one_off_session(
    app: AppHandle,
    host: State<'_, Host>,
    session_id: Option<String>,
) -> Result<SessionStart, String> {
    let host = host.inner().clone();
    run_blocking(move || {
        let mut state = host.lock()?;
        if let Some(id) = session_id {
            let session = state
                .sessions
                .get(&id)
                .filter(|session| session.one_off)
                .ok_or("This one-off session is no longer available.")?;
            if !session.process.is_open()? {
                return Err("This one-off session has ended.".into());
            }
            let process_id = session.process_id.clone();
            state.workspace = None;
            state.active = Some(id.clone());
            state.provider_setup = None;
            return Ok(SessionStart {
                id,
                process_id,
                workspace: None,
            });
        }
        let data = app_data(&app)?;
        let pi = installer::ensure_installed(&data)?;
        let id = Uuid::new_v4().to_string();
        let process_id = Uuid::new_v4().to_string();
        let process = PiProcess::start_one_off(&pi, app, process_id.clone())?;
        state.sessions.insert(
            id.clone(),
            RunningSession {
                root: PathBuf::new(),
                main_root: PathBuf::new(),
                dir: PathBuf::new(),
                one_off: true,
                process_id: process_id.clone(),
                process,
            },
        );
        state.workspace = None;
        state.active = Some(id.clone());
        state.provider_setup = None;
        Ok(SessionStart {
            id,
            process_id,
            workspace: None,
        })
    })
    .await
}
