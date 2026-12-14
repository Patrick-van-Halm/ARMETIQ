use std::{
    fs::{self, File, OpenOptions},
    io,
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Emitter, EventTarget, Manager, Monitor, PhysicalPosition, PhysicalSize, RunEvent,
    State, WebviewWindow, WindowEvent,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

const GEOMETRY_FILE: &str = "window-geometry.json";
const RUNNING_FILE: &str = "window-running";
const CLOSE_EVENT: &str = "armetiq:close-requested";

#[derive(Clone, Deserialize, PartialEq, Serialize)]
struct Geometry {
    monitor: Option<String>,
    monitor_origin: (i32, i32),
    offset: (f64, f64),
    size: (f64, f64),
    maximized: bool,
}

impl Geometry {
    fn restore(&self, window: &WebviewWindow) -> Option<()> {
        if self.size.0 <= 0.0 || self.size.1 <= 0.0 {
            return None;
        }
        let monitors = window.available_monitors().ok()?;
        let same_name = |monitor: &&Monitor| monitor.name() == self.monitor.as_ref();
        let monitor = monitors
            .iter()
            .filter(same_name)
            .find(|monitor| {
                let position = monitor.position();
                (position.x, position.y) == self.monitor_origin
            })
            .or_else(|| {
                self.monitor.as_ref()?;
                monitors.iter().find(same_name)
            })
            .cloned()
            .or_else(|| window.primary_monitor().ok().flatten())?;
        let area = monitor.work_area();
        let scale = monitor.scale_factor();
        let inner = window.inner_size().ok()?;
        let outer = window.outer_size().ok()?;
        let frame_scale = scale / window.scale_factor().ok()?;
        let frame_width =
            (f64::from(outer.width.saturating_sub(inner.width)) * frame_scale).round() as u32;
        let frame_height =
            (f64::from(outer.height.saturating_sub(inner.height)) * frame_scale).round() as u32;
        let (width, x) = fit_axis(
            area.size.width,
            frame_width,
            self.size.0,
            self.offset.0,
            scale,
        );
        let (height, y) = fit_axis(
            area.size.height,
            frame_height,
            self.size.1,
            self.offset.1,
            scale,
        );
        window
            .set_position(PhysicalPosition::new(
                area.position.x.saturating_add(x),
                area.position.y.saturating_add(y),
            ))
            .ok()?;
        window.set_size(PhysicalSize::new(width, height)).ok()?;
        Some(())
    }
}

fn fit_axis(available: u32, frame: u32, size: f64, offset: f64, scale: f64) -> (u32, i32) {
    let size = ((size * scale).round() as u32).clamp(1, available.saturating_sub(frame).max(1));
    let offset =
        ((offset * scale).round() as u32).min(available.saturating_sub(size.saturating_add(frame)));
    (size, offset as i32)
}

struct Persistence {
    _lock: File,
    directory: PathBuf,
    unclean_exit: bool,
    bounds: Option<Geometry>,
    saved: Option<Geometry>,
    pending_save: Option<tauri::async_runtime::JoinHandle<()>>,
}

impl Persistence {
    fn start(directory: &Path) -> io::Result<Option<Self>> {
        fs::create_dir_all(directory)?;
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(directory.join("window-lifecycle.lock"))?;
        match lock.try_lock() {
            Ok(()) => {}
            Err(std::fs::TryLockError::WouldBlock) => return Ok(None),
            Err(std::fs::TryLockError::Error(error)) => return Err(error),
        }
        let marker = directory.join(RUNNING_FILE);
        let unclean_exit = marker.try_exists()?;
        File::create(marker)?.sync_all()?;
        let saved = fs::read(directory.join(GEOMETRY_FILE))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok());
        Ok(Some(Self {
            _lock: lock,
            directory: directory.to_owned(),
            unclean_exit,
            bounds: None,
            saved,
            pending_save: None,
        }))
    }

    fn capture(&mut self, window: &WebviewWindow) -> Option<()> {
        if window.is_minimized().ok()? {
            return None;
        }
        let monitor = window.current_monitor().ok()??;
        let area = monitor.work_area();
        let monitor_origin = (monitor.position().x, monitor.position().y);
        let maximized = window.is_maximized().ok()?;
        if maximized {
            // Keep the last normal bounds, even if the maximized window moves to another monitor.
            let bounds = self.bounds.as_mut()?;
            bounds.monitor = monitor.name().cloned();
            bounds.monitor_origin = monitor_origin;
            bounds.maximized = true;
        } else {
            let position = window.outer_position().ok()?;
            let inner = window.inner_size().ok()?;
            if inner.width == 0 || inner.height == 0 {
                return None;
            }
            let scale = monitor.scale_factor();
            self.bounds = Some(Geometry {
                monitor: monitor.name().cloned(),
                monitor_origin,
                offset: (
                    (f64::from(position.x) - f64::from(area.position.x)) / scale,
                    (f64::from(position.y) - f64::from(area.position.y)) / scale,
                ),
                size: (
                    f64::from(inner.width) / scale,
                    f64::from(inner.height) / scale,
                ),
                maximized: false,
            });
        }
        Some(())
    }

    fn save(&mut self) -> io::Result<()> {
        if let Some(bounds) = &self.bounds
            && self.saved.as_ref() != Some(bounds)
        {
            let file = tempfile::NamedTempFile::new_in(&self.directory)?;
            serde_json::to_writer(file.as_file(), bounds)?;
            file.persist(self.directory.join(GEOMETRY_FILE))?;
            self.saved = Some(bounds.clone());
        }
        Ok(())
    }
}

#[derive(Default)]
enum CloseFlow {
    #[default]
    NotReady,
    Ready,
    Awaiting(String),
    Confirming,
    Exiting,
}

pub struct WindowLifecycle {
    persistence: Option<Mutex<Persistence>>,
    close: Mutex<CloseFlow>,
    background: bool,
}

pub fn setup(window: &WebviewWindow, directory: &Path, background: bool) {
    let persistence = if background {
        None
    } else {
        match Persistence::start(directory) {
            Ok(persistence) => persistence.map(|mut persistence| {
                if let Some(saved) = &persistence.saved {
                    saved.restore(window);
                }
                persistence.capture(window);
                if persistence
                    .saved
                    .as_ref()
                    .is_some_and(|saved| saved.maximized)
                {
                    if let Err(error) = window.maximize() {
                        eprintln!("Could not restore the maximized window: {error}");
                    } else if let Some(bounds) = &mut persistence.bounds {
                        bounds.maximized = true;
                    }
                }
                Mutex::new(persistence)
            }),
            Err(error) => {
                eprintln!("Could not start window persistence: {error}");
                None
            }
        }
    };
    window.manage(WindowLifecycle {
        persistence,
        close: Mutex::default(),
        background,
    });
}

fn save_geometry(window: &WebviewWindow) {
    let lifecycle = window.state::<WindowLifecycle>();
    if let Some(persistence) = &lifecycle.persistence
        && let Ok(mut persistence) = persistence.lock()
    {
        persistence.capture(window);
        if let Err(error) = persistence.save() {
            eprintln!("Could not save window geometry: {error}");
        }
    }
}

fn schedule_save(window: WebviewWindow, lifecycle: &WindowLifecycle) {
    if let Some(persistence) = &lifecycle.persistence
        && let Ok(mut persistence) = persistence.lock()
    {
        if let Some(pending) = persistence.pending_save.take() {
            pending.abort();
        }
        persistence.pending_save = Some(tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(250)).await;
            let main = window.clone();
            if let Err(error) = window.run_on_main_thread(move || save_geometry(&main)) {
                eprintln!("Could not schedule a window geometry save: {error}");
            }
        }));
    }
}

fn begin_close(window: &WebviewWindow, lifecycle: &WindowLifecycle) -> bool {
    let id = {
        let Ok(mut close) = lifecycle.close.lock() else {
            return true;
        };
        match &*close {
            CloseFlow::NotReady | CloseFlow::Exiting => return false,
            CloseFlow::Confirming => return true,
            CloseFlow::Awaiting(id) => id.clone(),
            CloseFlow::Ready => {
                let id = uuid::Uuid::new_v4().to_string();
                *close = CloseFlow::Awaiting(id.clone());
                id
            }
        }
    };
    if let Err(error) = window.emit_to(EventTarget::webview_window("main"), CLOSE_EVENT, id) {
        eprintln!("Could not send the window close request: {error}");
        reset_close(lifecycle);
    }
    true
}

fn reset_close(lifecycle: &WindowLifecycle) {
    if let Ok(mut close) = lifecycle.close.lock() {
        *close = CloseFlow::Ready;
    }
}

pub fn on_event(app: &AppHandle, event: &RunEvent) {
    let Some(lifecycle) = app.try_state::<WindowLifecycle>() else {
        return;
    };
    match event {
        RunEvent::WindowEvent { label, event, .. } if label == "main" => {
            let Some(window) = app.get_webview_window(label) else {
                return;
            };
            match event {
                WindowEvent::Moved(_)
                | WindowEvent::Resized(_)
                | WindowEvent::ScaleFactorChanged { .. } => {
                    schedule_save(window, &lifecycle);
                }
                WindowEvent::CloseRequested { api, .. } => {
                    save_geometry(&window);
                    if begin_close(&window, &lifecycle) {
                        api.prevent_close();
                    }
                }
                _ => {}
            }
        }
        RunEvent::ExitRequested {
            code: None, api, ..
        } => {
            if let Some(window) = app.get_webview_window("main")
                && begin_close(&window, &lifecycle)
            {
                api.prevent_exit();
            }
        }
        RunEvent::Exit => {
            if let Some(persistence) = &lifecycle.persistence
                && let Ok(persistence) = persistence.lock()
                && let Err(error) = fs::remove_file(persistence.directory.join(RUNNING_FILE))
            {
                eprintln!("Could not clear the window crash marker: {error}");
            }
        }
        _ => {}
    }
}

fn ensure_main(window: &WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Window lifecycle commands are only available to the main window.".to_owned());
    }
    Ok(())
}

#[tauri::command]
pub fn window_lifecycle_ready(
    window: WebviewWindow,
    lifecycle: State<'_, WindowLifecycle>,
) -> Result<bool, String> {
    ensure_main(&window)?;
    if lifecycle.background {
        return Ok(false);
    }
    let mut close = lifecycle.close.lock().map_err(|error| error.to_string())?;
    if matches!(*close, CloseFlow::NotReady | CloseFlow::Awaiting(_)) {
        *close = CloseFlow::Ready;
    }
    Ok(lifecycle
        .persistence
        .as_ref()
        .and_then(|persistence| persistence.lock().ok())
        .is_some_and(|persistence| persistence.unclean_exit))
}

fn complete_close(window: &WebviewWindow) {
    save_geometry(window);
    if let Ok(mut close) = window.state::<WindowLifecycle>().close.lock() {
        *close = CloseFlow::Exiting;
    }
    window.app_handle().exit(0);
}

#[tauri::command]
pub fn resolve_window_close(
    window: WebviewWindow,
    lifecycle: State<'_, WindowLifecycle>,
    request_id: String,
    agents_running: bool,
    terminals_running: bool,
    unsaved_files: bool,
    unsaved_drafts: bool,
) -> Result<(), String> {
    ensure_main(&window)?;
    {
        let mut close = lifecycle.close.lock().map_err(|error| error.to_string())?;
        if !matches!(&*close, CloseFlow::Awaiting(id) if id == &request_id) {
            return Ok(());
        }
        *close = CloseFlow::Confirming;
    }
    let mut consequences = Vec::new();
    if agents_running {
        consequences.push("Active agents will stop.");
    }
    if terminals_running {
        consequences.push("Running terminals will stop.");
    }
    if unsaved_files {
        consequences.push("You have file edits that have not been saved to disk.");
    }
    if unsaved_drafts {
        consequences.push("Some drafts or settings could not be saved.");
    }
    if consequences.is_empty() {
        complete_close(&window);
    } else {
        window
            .dialog()
            .message(consequences.join("\n"))
            .title("Quit ARMETIQ?")
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom(
                "Quit".to_owned(),
                "Keep open".to_owned(),
            ))
            .parent(&window)
            .show(move |quit| {
                if quit {
                    complete_close(&window);
                } else {
                    reset_close(&window.state::<WindowLifecycle>());
                }
            });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::fit_axis;

    #[test]
    fn keeps_a_window_reachable_on_a_smaller_monitor() {
        assert_eq!(fit_axis(800, 16, 900.0, -1800.0, 1.25), (784, 0));
        assert_eq!(fit_axis(800, 16, 400.0, 680.0, 1.25), (500, 284));
    }
}
