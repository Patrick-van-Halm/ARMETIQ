//! Tells the UI while ARMETIQ opens a new connection to a WSL or SSH machine, so the
//! project splash can say so.

use crate::stack_target::Target;
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

const EVENT: &str = "remote-connecting";
static APP: OnceLock<AppHandle> = OnceLock::new();
static CURRENT: Mutex<Option<String>> = Mutex::new(None);

/// Sends connection updates to this app's windows.
pub fn watch(app: &AppHandle) {
    let _ = APP.set(app.clone());
}

/// The machine ARMETIQ is connecting to, for a window that missed the event.
#[tauri::command]
pub fn remote_connecting() -> Option<String> {
    CURRENT.lock().ok().and_then(|current| current.clone())
}

/// Reports the connection to `target` until the returned guard drops.
pub(super) fn report(target: &Target) -> Reporting {
    set(Some(match target {
        Target::Wsl { distro } => distro.clone(),
        Target::Ssh { host, user, .. } => format!("{user}@{host}"),
        Target::Local => "this computer".into(),
    }));
    Reporting
}

pub(super) struct Reporting;

impl Drop for Reporting {
    fn drop(&mut self) {
        set(None);
    }
}

fn set(machine: Option<String>) {
    if let Ok(mut current) = CURRENT.lock() {
        current.clone_from(&machine);
    }
    if let Some(app) = APP.get() {
        let _ = app.emit(EVENT, machine);
    }
}
