use std::{
    collections::HashMap,
    io::{self, Read, Write},
    path::Path,
    sync::{
        Arc, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicBool, Ordering},
        mpsc::{SyncSender, TrySendError, sync_channel},
    },
    thread,
    time::Duration,
};

use portable_pty::{Child, MasterPty, PtySize, native_pty_system};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State, WebviewWindow, async_runtime, ipc::Channel};

pub(crate) mod package_scripts;
mod profiles;
mod remote;
mod task;

use task::Task;

const MAX_TERMINALS: usize = 16;
const CHECK_INTERVAL: Duration = Duration::from_millis(100);

#[derive(Default)]
pub struct Terminals(Mutex<Registry>);

#[derive(Default)]
struct Registry {
    shutting_down: bool,
    tabs: HashMap<String, Terminal>,
}

struct Terminal {
    session: Arc<Session>,
    master: Box<dyn MasterPty + Send>,
    input: SyncSender<String>,
}

struct Session {
    child: Mutex<Box<dyn Child + Send + Sync>>,
    stopped: AtomicBool,
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum TerminalOutput {
    Data {
        data: Vec<u8>,
    },
    Exit {
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
}

impl Session {
    fn child(&self) -> MutexGuard<'_, Box<dyn Child + Send + Sync>> {
        self.child.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn stop(&self) {
        let mut child = self.child();
        if !self.stopped.swap(true, Ordering::Relaxed) && !matches!(child.try_wait(), Ok(Some(_))) {
            let _ = child.kill();
        }
    }
}

impl Terminals {
    fn registry(&self) -> MutexGuard<'_, Registry> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn take_tabs(&self, shutting_down: bool) -> HashMap<String, Terminal> {
        let mut registry = self.registry();
        registry.shutting_down |= shutting_down;
        std::mem::take(&mut registry.tabs)
    }

    pub fn reset(&self) {
        let tabs = self.take_tabs(false);
        if !tabs.is_empty() {
            async_runtime::spawn_blocking(move || stop_tabs(tabs));
        }
    }

    pub fn shutdown(&self) {
        stop_tabs(self.take_tabs(true));
    }
}

fn stop_tabs(tabs: HashMap<String, Terminal>) {
    for terminal in tabs.into_values() {
        terminal.session.stop();
    }
}

// Like the browser commands, require the main Tauri webview. Tauri denies custom
// commands to remote origins by default; the raw browser child has no Tauri IPC.
fn require_main(window: &WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("The terminal is only available in the main ARMETIQ window.".into());
    }
    Ok(())
}

fn terminal_size(cols: u16, rows: u16) -> Result<PtySize, String> {
    // Windows ConPTY takes signed dimensions.
    if !(1..=32767).contains(&cols) || !(1..=32767).contains(&rows) {
        return Err("Invalid terminal size.".into());
    }
    Ok(PtySize {
        cols,
        rows,
        pixel_width: 0,
        pixel_height: 0,
    })
}

#[tauri::command]
pub async fn terminal_profiles(window: WebviewWindow) -> Result<Vec<profiles::Profile>, String> {
    require_main(&window)?;
    async_runtime::spawn_blocking(profiles::available)
        .await
        .map_err(|error| error.to_string())
}

#[derive(Deserialize)]
pub struct TerminalDimensions {
    cols: u16,
    rows: u16,
}

#[tauri::command]
pub async fn terminal_open(
    window: WebviewWindow,
    id: String,
    cwd: String,
    profile: Option<String>,
    task: Option<Task>,
    size: TerminalDimensions,
    output: Channel<TerminalOutput>,
) -> Result<(), String> {
    require_main(&window)?;
    if id.trim().is_empty() || id.len() > 128 {
        return Err("Invalid terminal tab ID.".into());
    }
    let size = terminal_size(size.cols, size.rows)?;
    let app = window.app_handle().clone();
    async_runtime::spawn_blocking(move || {
        open(
            app,
            id,
            &cwd,
            profile.as_deref().unwrap_or("default"),
            task.as_ref(),
            size,
            output,
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

fn prepare_checkout(app: &AppHandle, cwd: &str) -> Result<(), String> {
    let root = Path::new(cwd);
    if crate::remote_server::ssh_location(root).is_none() {
        return Ok(());
    }
    let workspace = app.state::<crate::Host>().lock()?.workspace.clone();
    if let Some(stack) = workspace.filter(|workspace| workspace.stack_name.is_some()) {
        for (_, target, path) in crate::stack::file_repos(&stack)? {
            if crate::stack::virtual_member_root(&target, &path)? == root {
                crate::remote_server::ssh_member_root(target, &path)?;
                return Ok(());
            }
        }
        return Err("Select an SSH repository in the current stack.".into());
    }
    Ok(())
}

fn local_cwd(cwd: &str) -> Result<&Path, String> {
    #[cfg(windows)]
    // Command Prompt and WSL need a drive path without the verbatim prefix.
    let cwd = cwd.strip_prefix(r"\\?\").unwrap_or(cwd);
    let cwd = Path::new(cwd);
    #[cfg(windows)]
    if !profiles::drive_path(cwd) {
        return Err("The console requires a folder on a local or mapped drive.".into());
    }
    if !cwd.is_absolute() || !cwd.is_dir() {
        return Err("Choose an existing local folder for the terminal.".into());
    }
    Ok(cwd)
}

fn open(
    app: AppHandle,
    id: String,
    cwd: &str,
    profile: &str,
    task: Option<&Task>,
    size: PtySize,
    output: Channel<TerminalOutput>,
) -> Result<(), String> {
    prepare_checkout(&app, cwd)?;
    let program = match remote::command(cwd, task)? {
        Some(program) => program,
        None => {
            let cwd = local_cwd(cwd)?;
            match task {
                Some(task) => task.command(cwd)?,
                None => profiles::command(profile, cwd)?,
            }
        }
    };
    let label = task.map_or("Shell", Task::label);
    let terminals = app.state::<Terminals>();
    let mut registry = terminals.registry();
    if registry.shutting_down {
        return Err("ARMETIQ is closing.".into());
    }
    if registry.tabs.contains_key(&id) {
        return Err("This terminal tab is already open.".into());
    }
    if registry.tabs.len() >= MAX_TERMINALS {
        return Err("Close a terminal tab before opening another.".into());
    }

    let pair = native_pty_system()
        .openpty(size)
        .map_err(|error| format!("Could not open a terminal: {error}"))?;
    let reader = Reader::new(pair.master.as_ref())?;
    let mut writer = pair
        .master
        .take_writer()
        .map_err(|error| error.to_string())?;
    let child = pair
        .slave
        .spawn_command(program)
        .map_err(|error| error.to_string())?;
    drop(pair.slave);
    let session = Arc::new(Session {
        child: Mutex::new(child),
        stopped: AtomicBool::new(false),
    });
    let (input, messages) = sync_channel::<String>(32);
    registry.tabs.insert(
        id.clone(),
        Terminal {
            session: session.clone(),
            master: pair.master,
            input,
        },
    );
    let reading = session.clone();
    let channel = output.clone();
    let reader = async_runtime::spawn_blocking(move || read_output(reader, &reading, channel));
    let writing = session.clone();
    async_runtime::spawn_blocking(move || {
        while let Ok(message) = messages.recv() {
            if write_input(&mut writer, &writing, message.as_bytes()).is_err() {
                writing.stop();
                break;
            }
        }
    });
    drop(registry);
    let waiter = async_runtime::spawn_blocking(move || wait_for_exit(app, &id, &session));
    async_runtime::spawn(async move {
        let status = waiter.await;
        let error = reader.await.unwrap_or_else(|error| Some(error.to_string()));
        let error = error.or_else(|| match status {
            Ok(Ok(status)) if status.success() => None,
            Ok(Ok(status)) => Some(format!("{label} failed: {status}.")),
            Ok(Err(error)) => Some(format!("Could not get exit status: {error}")),
            Err(error) => Some(error.to_string()),
        });
        let _ = output.send(TerminalOutput::Exit { error });
    });
    Ok(())
}

fn write_input(mut writer: impl Write, session: &Session, mut bytes: &[u8]) -> io::Result<()> {
    while !bytes.is_empty() && !session.stopped.load(Ordering::Relaxed) {
        match writer.write(bytes) {
            Ok(0) => return Err(io::ErrorKind::WriteZero.into()),
            Ok(n) => bytes = &bytes[n..],
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(10));
            }
            Err(error) => return Err(error),
        }
    }
    writer.flush()
}

fn read_output(
    mut reader: Reader,
    session: &Session,
    output: Channel<TerminalOutput>,
) -> Option<String> {
    // Keep worst-case serialized byte arrays below Tauri's direct channel limit.
    let mut bytes = [0; 2040];
    let mut connected = true;
    let error = loop {
        match reader.read(&mut bytes, session) {
            Ok(0) => break None,
            Ok(n) => {
                if connected
                    && output
                        .send(TerminalOutput::Data {
                            data: bytes[..n].to_vec(),
                        })
                        .is_err()
                {
                    connected = false;
                    session.stop();
                    // On Windows, keep draining until the pseudo console can close.
                }
            }
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => break Some(format!("Could not read terminal output: {error}")),
        }
    };
    session.stop();
    error
}

fn wait_for_exit(
    app: AppHandle,
    id: &str,
    session: &Arc<Session>,
) -> io::Result<portable_pty::ExitStatus> {
    let result = loop {
        {
            let mut child = session.child();
            match child.try_wait() {
                Ok(None) => (),
                Ok(Some(status)) => break Ok(status),
                Err(error) => {
                    let _ = child.kill();
                    break Err(error);
                }
            }
        }
        thread::sleep(CHECK_INTERVAL);
    };
    session.stopped.store(true, Ordering::Relaxed);
    let terminal = {
        let terminals = app.state::<Terminals>();
        let mut registry = terminals.registry();
        if registry
            .tabs
            .get(id)
            .is_some_and(|tab| Arc::ptr_eq(&tab.session, session))
        {
            registry.tabs.remove(id)
        } else {
            None
        }
    };
    // Close the ConPTY master before waiting for its reader to observe EOF.
    drop(terminal);
    result
}

#[tauri::command]
pub fn terminal_write(
    window: WebviewWindow,
    terminals: State<'_, Terminals>,
    id: String,
    data: String,
) -> Result<(), String> {
    require_main(&window)?;
    if data.len() > 1024 * 1024 {
        return Err("Terminal input is too large.".into());
    }
    let registry = terminals.registry();
    let terminal = registry.tabs.get(&id).ok_or("This terminal is closed.")?;
    terminal.input.try_send(data).map_err(|error| match error {
        TrySendError::Full(_) => "The terminal is busy. Try again.".into(),
        TrySendError::Disconnected(_) => "This terminal is closed.".into(),
    })
}

#[tauri::command]
pub async fn terminal_resize(
    window: WebviewWindow,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    require_main(&window)?;
    let size = terminal_size(cols, rows)?;
    let app = window.app_handle().clone();
    async_runtime::spawn_blocking(move || {
        let terminals = app.state::<Terminals>();
        let registry = terminals.registry();
        if let Some(terminal) = registry.tabs.get(&id) {
            terminal
                .master
                .resize(size)
                .map_err(|error| error.to_string())?;
        }
        Ok(())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn terminal_close(window: WebviewWindow, id: String) -> Result<(), String> {
    require_main(&window)?;
    let app = window.app_handle().clone();
    async_runtime::spawn_blocking(move || {
        let terminal = app.state::<Terminals>().registry().tabs.remove(&id);
        if let Some(terminal) = terminal {
            terminal.session.stop();
        }
    })
    .await
    .map_err(|error| error.to_string())
}

#[cfg(windows)]
struct Reader(Box<dyn Read + Send>);

#[cfg(windows)]
impl Reader {
    fn new(master: &dyn MasterPty) -> Result<Self, String> {
        master
            .try_clone_reader()
            .map(Self)
            .map_err(|error| error.to_string())
    }

    fn read(&mut self, bytes: &mut [u8], _session: &Session) -> io::Result<usize> {
        self.0.read(bytes)
    }
}

#[cfg(unix)]
struct Reader {
    file: std::fs::File,
    final_reads: usize,
}

#[cfg(unix)]
impl Reader {
    fn new(master: &dyn MasterPty) -> Result<Self, String> {
        use std::os::fd::BorrowedFd;

        let fd = master
            .as_raw_fd()
            .ok_or("Terminal descriptor is unavailable.")?;
        // Both PTY copies share the open file description. Nonblocking I/O lets
        // us close even when a background process keeps the slave open.
        let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
        if flags == -1 || unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } == -1
        {
            return Err(io::Error::last_os_error().to_string());
        }
        // The master owns this descriptor until the duplicate has been made.
        let file = unsafe { BorrowedFd::borrow_raw(fd) }
            .try_clone_to_owned()
            .map_err(|error| error.to_string())?
            .into();
        Ok(Self {
            file,
            final_reads: 32,
        })
    }

    fn read(&mut self, bytes: &mut [u8], session: &Session) -> io::Result<usize> {
        use std::os::fd::AsRawFd;

        let mut poll_fd = libc::pollfd {
            fd: self.file.as_raw_fd(),
            events: libc::POLLIN,
            revents: 0,
        };
        loop {
            let stopped = session.stopped.load(Ordering::Relaxed);
            let timeout = if stopped {
                0
            } else {
                CHECK_INTERVAL.as_millis() as i32
            };
            if stopped && self.final_reads == 0 {
                return Ok(0);
            }
            // poll_fd points to one initialized descriptor owned by self.file.
            match unsafe { libc::poll(&mut poll_fd, 1, timeout) } {
                -1 => return Err(io::Error::last_os_error()),
                0 if stopped => return Ok(0),
                0 => continue,
                _ => match self.file.read(bytes) {
                    Err(error) if error.raw_os_error() == Some(libc::EIO) => return Ok(0),
                    Err(error) if error.kind() == io::ErrorKind::WouldBlock => continue,
                    result => {
                        if stopped {
                            self.final_reads -= 1;
                        }
                        return result;
                    }
                },
            }
        }
    }
}
