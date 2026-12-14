use std::{
    collections::HashMap,
    sync::{
        Arc, LazyLock, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};

static REQUESTS: LazyLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = LazyLock::new(Mutex::default);

pub(super) struct Request {
    id: String,
    cancel: Arc<AtomicBool>,
}

impl Request {
    pub(super) fn start(id: Option<String>) -> Result<Option<Self>, String> {
        let Some(id) = id else { return Ok(None) };
        if !crate::valid_id(&id) {
            return Err("Invalid remote request ID.".into());
        }
        let mut requests = REQUESTS
            .lock()
            .map_err(|_| "Remote request cancellation is unavailable.")?;
        if requests.contains_key(&id) {
            return Err("This remote request is already in progress.".into());
        }
        let cancel = Arc::new(AtomicBool::new(false));
        requests.insert(id.clone(), cancel.clone());
        Ok(Some(Self { id, cancel }))
    }

    pub(super) fn run<T>(&self, action: impl FnOnce() -> T) -> T {
        crate::remote_server::connecting::with_cancellation(self.cancel.clone(), action)
    }

    pub(super) async fn cancelled(&self) {
        while !self.cancel.load(Ordering::Relaxed) {
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
    }
}

impl Drop for Request {
    fn drop(&mut self) {
        if let Ok(mut requests) = REQUESTS.lock() {
            requests.remove(&self.id);
        }
    }
}

#[tauri::command]
pub(crate) fn cancel_remote_browse(request_id: String) -> Result<(), String> {
    let requests = REQUESTS
        .lock()
        .map_err(|_| "Remote request cancellation is unavailable.")?;
    if let Some(cancel) = requests.get(&request_id) {
        cancel.store(true, Ordering::Relaxed);
    }
    Ok(())
}
