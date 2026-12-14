//! Progress and cancellation for a new remote engine connection, not an existing session.

use crate::stack_target::Target;
use serde::Serialize;
use std::{
    cell::RefCell,
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, Ordering},
    },
};
use tauri::{AppHandle, Emitter};

const EVENT: &str = "remote-connecting";
pub(crate) const CANCELLED: &str =
    "Remote connection cancelled. You can try opening the workspace again.";
static APP: OnceLock<AppHandle> = OnceLock::new();
static CURRENT: Mutex<Option<Attempt>> = Mutex::new(None);
thread_local! {
    static CANCEL: RefCell<Option<Arc<AtomicBool>>> = const { RefCell::new(None) };
}

#[derive(Clone, Serialize)]
pub struct Progress {
    id: String,
    machine: String,
    step: &'static str,
    cancelling: bool,
}

struct Attempt {
    progress: Progress,
    cancel: Arc<AtomicBool>,
}

pub fn watch(app: &AppHandle) {
    let _ = APP.set(app.clone());
}

#[tauri::command]
pub fn remote_connecting() -> Option<Progress> {
    CURRENT
        .lock()
        .ok()?
        .as_ref()
        .map(|attempt| attempt.progress.clone())
}

#[tauri::command]
pub fn cancel_remote_connecting(id: String) -> Result<(), String> {
    let mut current = CURRENT
        .lock()
        .map_err(|_| "Remote connection state is unavailable.")?;
    if let Some(attempt) = current.as_mut().filter(|attempt| attempt.progress.id == id) {
        attempt.cancel.store(true, Ordering::Relaxed);
        attempt.progress.cancelling = true;
        emit(Some(&attempt.progress));
    }
    Ok(())
}

pub(crate) fn check_cancelled() -> Result<(), String> {
    CANCEL.with_borrow(|cancel| {
        if cancel
            .as_ref()
            .is_some_and(|flag| flag.load(Ordering::Relaxed))
        {
            Err(CANCELLED.into())
        } else {
            Ok(())
        }
    })
}

pub(crate) fn cancelable() -> bool {
    CANCEL.with_borrow(Option::is_some)
}

struct CancellationScope(Option<Arc<AtomicBool>>);

impl Drop for CancellationScope {
    fn drop(&mut self) {
        CANCEL.replace(self.0.take());
    }
}

pub(crate) fn with_cancellation<T>(cancel: Arc<AtomicBool>, action: impl FnOnce() -> T) -> T {
    let _scope = CancellationScope(CANCEL.replace(Some(cancel)));
    action()
}

pub(super) fn report(target: &Target) -> Reporting {
    let progress = Progress {
        id: uuid::Uuid::new_v4().to_string(),
        machine: crate::stack::target_label(target),
        step: "Checking the remote Pi engine…",
        cancelling: false,
    };
    let cancel = Arc::new(AtomicBool::new(false));
    let previous = CANCEL.replace(Some(cancel.clone()));
    if let Ok(mut current) = CURRENT.lock() {
        emit(Some(&progress));
        *current = Some(Attempt { progress, cancel });
    }
    Reporting {
        _scope: CancellationScope(previous),
    }
}

pub(super) struct Reporting {
    _scope: CancellationScope,
}

impl Drop for Reporting {
    fn drop(&mut self) {
        if let Ok(mut current) = CURRENT.lock() {
            *current = None;
            emit(None);
        }
    }
}

pub(super) fn step(step: &'static str) {
    if let Ok(mut current) = CURRENT.lock()
        && let Some(attempt) = current.as_mut()
        && cancelable()
    {
        attempt.progress.step = step;
        emit(Some(&attempt.progress));
    }
}

fn emit(progress: Option<&Progress>) {
    if let Some(app) = APP.get() {
        let _ = app.emit(EVENT, progress);
    }
}
