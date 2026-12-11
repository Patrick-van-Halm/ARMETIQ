//! Moves running sessions onto a newly installed Pi engine once each is idle.

use std::{path::Path, time::Duration};

use tauri::{AppHandle, Manager};

use crate::{Host, session_pool};

/// Restarts idle sessions on `executable` and returns how many could not switch.
pub(crate) fn restart_sessions(app: &AppHandle, executable: &Path) -> Result<usize, String> {
    session_pool::reset(app);
    let host = app.state::<Host>();
    let (mut sessions, mut setup) = {
        let state = host.lock()?;
        (
            state
                .sessions
                .iter()
                .filter(|(_, session)| !session.one_off)
                .map(|(id, session)| (id.clone(), session.process_id.clone()))
                .collect::<Vec<_>>(),
            state.provider_setup.as_ref().map(|(id, _)| id.clone()),
        )
    };
    let mut failures = 0;
    while !sessions.is_empty() || setup.is_some() {
        for index in (0..sessions.len()).rev() {
            let (id, expected) = &sessions[index];
            let mut state = host.lock()?;
            let Some(session) = state
                .sessions
                .get_mut(id)
                .filter(|session| &session.process_id == expected)
            else {
                sessions.swap_remove(index);
                continue;
            };
            match session.process.restart_when_idle(
                executable,
                Some((&session.root, &session.dir, true, &session.main_root)),
                app,
                expected,
            ) {
                Ok(None) => {}
                result => {
                    failures += usize::from(result.is_err());
                    sessions.swap_remove(index);
                }
            }
        }
        if let Some(expected) = &setup {
            let mut state = host.lock()?;
            let result = match state.provider_setup.as_mut() {
                Some((id, process)) if id == expected => {
                    process.restart_when_idle(executable, None, app, expected)
                }
                _ => Ok(Some(())),
            };
            if !matches!(result, Ok(None)) {
                failures += usize::from(result.is_err());
                setup = None;
            }
        }
        if !sessions.is_empty() || setup.is_some() {
            std::thread::sleep(Duration::from_millis(250));
        }
    }
    Ok(failures)
}
