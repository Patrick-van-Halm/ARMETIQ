//! Host side of the ARMETIQ server: one transport process per remote target that carries
//! requests and channels as JSON lines (see `armetiq-server.js`). Channels are remote processes
//! started by the host, or tunnels that remote programs open to reach Windows programs.

use super::Prepared;
use crate::{
    remote_folders::{quote, ssh_stream, wsl_command},
    stack_target::Target,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap},
    io::{BufRead, BufReader, Write},
    path::{Component, Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicU64, Ordering},
        mpsc::{self, RecvTimeoutError},
    },
    thread,
    time::{Duration, Instant},
};

const SERVER: &str = include_str!("../armetiq-server.js");
// Reads the server source from the first stdin line, then hands it the rest of the stream.
pub(super) const LOADER: &str = r#"let b="";const s=process.stdin;s.setEncoding("utf8");const f=(d)=>{b+=d;const i=b.indexOf("\n");if(i<0)return;s.off("data",f);new Function("require","rest",JSON.parse(b.slice(0,i)))(require,b.slice(i+1))};s.on("data",f)"#;
const REPLY_TIMEOUT: Duration = Duration::from_secs(30);
pub(super) const LOST: &str =
    "The connection to the ARMETIQ server was lost. Reconnect and try again.";

pub enum Event {
    Line(String),
    /// The channel ended. `None` means its exit code is unknown, such as after a lost connection.
    Exit(
        #[cfg_attr(
            not(test),
            expect(dead_code, reason = "Remote sessions report exit codes.")
        )]
        Option<i32>,
    ),
}

/// A program to run: on the remote machine for `spawn`, or on Windows for a tunnel.
#[derive(Clone, Debug, Default, Serialize, PartialEq)]
pub struct Process {
    pub command: String,
    pub args: Vec<String>,
    pub cwd: Option<String>,
    pub env: BTreeMap<String, String>,
}

/// What the server reported about itself when it started.
#[derive(Default, Deserialize)]
pub struct ServerInfo {
    /// The remote Pi engine executable.
    pub engine: String,
    /// The remote user's home folder.
    pub home: String,
    /// Relays its stdio to a Windows program: `<engine> <bridge> <kind> <id>` with `BUN_BE_BUN=1`.
    pub bridge: String,
    pub socket: String,
    pub token: String,
    /// A program that answers credential vault requests through the Windows vault.
    pub vault: String,
    /// Where `put` writes the `files` root (removed with the server) and `sessions` root.
    pub files: String,
    pub sessions: String,
}

/// Uploads are sent in requests of about this many bytes.
const PUT_BATCH: usize = 2 * 1024 * 1024;

type Reply = mpsc::Sender<Result<Value, String>>;

#[derive(Default)]
struct Routes {
    replies: HashMap<u64, Reply>,
    channels: HashMap<String, mpsc::Sender<Event>>,
    /// Local folders that receive a channel's mirrored session files.
    mirrors: HashMap<String, PathBuf>,
    lost: bool,
}

/// Writes frames to the server. Shared with the threads that serve tunnels.
pub(super) struct Writer(Mutex<ChildStdin>);

impl Writer {
    pub(super) fn frame(&self, frame: &Value) -> Result<(), String> {
        let mut stdin = self.0.lock().map_err(|_| LOST)?;
        serde_json::to_writer(&mut *stdin, frame)
            .map_err(|_| LOST)
            .and_then(|()| stdin.write_all(b"\n").map_err(|_| LOST))
            .and_then(|()| stdin.flush().map_err(|_| LOST))
            .map_err(str::to_owned)
    }
}

/// Windows programs that remote programs may reach, by tunnel key.
type Tunnels = Mutex<HashMap<String, Process>>;

pub struct Connection {
    child: Mutex<Child>,
    writer: Arc<Writer>,
    routes: Arc<Mutex<Routes>>,
    tunnels: Arc<Tunnels>,
    next: AtomicU64,
    info: ServerInfo,
}

fn lock<T>(mutex: &Mutex<T>) -> Result<MutexGuard<'_, T>, String> {
    mutex.lock().map_err(|_| LOST.to_string())
}

impl Connection {
    pub fn open(prepared: &Prepared, target: &Target, trust_dir: &Path) -> Result<Self, String> {
        let argv = [
            "env",
            "BUN_BE_BUN=1",
            prepared.executable.as_str(),
            "-e",
            LOADER,
        ];
        match target {
            Target::Local => Err("Choose a WSL or SSH target for the ARMETIQ server.".into()),
            Target::Wsl { distro } => {
                let mut command = wsl_command(distro)?;
                command.args(argv);
                Self::start(command)
            }
            Target::Ssh {
                host,
                port,
                user,
                key,
                stored_password,
            } => {
                let remote = argv.map(quote).join(" ");
                let (command, _host_keys) = ssh_stream(
                    host,
                    *port,
                    user,
                    key.as_deref(),
                    *stored_password,
                    &remote,
                    trust_dir,
                )?;
                // The host-key check is done once the server answers.
                Self::start(command)
            }
        }
    }

    pub(super) fn start(mut command: Command) -> Result<Self, String> {
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| format!("Could not start the ARMETIQ server ({error})."))?;
        let stdin = child.stdin.take().expect("server stdin is piped");
        let stdout = child.stdout.take().expect("server stdout is piped");
        let writer = Arc::new(Writer(Mutex::new(stdin)));
        let routes = Arc::new(Mutex::new(Routes::default()));
        let tunnels = Arc::new(Tunnels::default());
        let (reader, reader_writer, reader_tunnels) =
            (routes.clone(), writer.clone(), tunnels.clone());
        thread::spawn(move || {
            route(
                BufReader::new(stdout),
                &reader,
                &reader_writer,
                &reader_tunnels,
            );
        });
        let mut connection = Self {
            child: Mutex::new(child),
            writer,
            routes,
            tunnels,
            next: AtomicU64::new(1),
            info: ServerInfo::default(),
        };
        let unavailable = "The ARMETIQ server didn't start on the remote machine. Check the connection and try again.";
        connection
            .writer
            .frame(&Value::String(SERVER.into()))
            .map_err(|_| unavailable)?;
        let hello = connection.request("hello", json!({})).map_err(|error| {
            if error == super::connecting::CANCELLED {
                error
            } else {
                format!("{unavailable} {error}")
            }
        })?;
        connection.info = serde_json::from_value::<ServerInfo>(hello)
            .ok()
            .filter(|info| {
                [
                    &info.engine,
                    &info.bridge,
                    &info.socket,
                    &info.vault,
                    &info.files,
                    &info.sessions,
                ]
                .iter()
                .all(|path| path.starts_with('/'))
                    && info.token.len() == 64
            })
            .ok_or(unavailable)?;
        Ok(connection)
    }

    pub fn request(&self, method: &str, params: Value) -> Result<Value, String> {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (reply, result) = mpsc::channel();
        {
            let mut routes = lock(&self.routes)?;
            if routes.lost {
                return Err(LOST.into());
            }
            routes.replies.insert(id, reply);
        }
        let sent = self
            .writer
            .frame(&json!({"id": id, "m": method, "p": params}));
        let result = sent
            .and_then(|()| receive(&result))
            .and_then(|result| result);
        lock(&self.routes)?.replies.remove(&id);
        result
    }

    /// Starts a process on the remote machine; its stdout lines and exit arrive on the receiver.
    pub fn spawn(&self, channel: &str, process: &Process) -> Result<mpsc::Receiver<Event>, String> {
        self.spawn_with(channel, process, json!({}), None)
    }

    /// Like `spawn`, with server options (`mirror`, `cleanup`). Files the server mirrors are
    /// written under `mirror_to` before the exit is reported.
    pub fn spawn_with(
        &self,
        channel: &str,
        process: &Process,
        options: Value,
        mirror_to: Option<PathBuf>,
    ) -> Result<mpsc::Receiver<Event>, String> {
        let (events, receiver) = mpsc::channel();
        {
            let mut routes = lock(&self.routes)?;
            if routes.lost {
                return Err(LOST.into());
            }
            if routes.channels.contains_key(channel) {
                return Err("This process channel is already in use.".into());
            }
            routes.channels.insert(channel.to_owned(), events);
            if let Some(dir) = mirror_to {
                routes.mirrors.insert(channel.to_owned(), dir);
            }
        }
        let mut params = serde_json::to_value(process).map_err(|error| error.to_string())?;
        if let (Some(params), Value::Object(options)) = (params.as_object_mut(), options) {
            params.extend(options);
        }
        params["channel"] = channel.into();
        if let Err(error) = self.request("spawn", params) {
            let mut routes = lock(&self.routes)?;
            routes.channels.remove(channel);
            routes.mirrors.remove(channel);
            return Err(error);
        }
        Ok(receiver)
    }

    /// Writes files under a server root (`files` or `sessions`); paths use `/`.
    pub fn put(&self, root: &str, files: &[(String, Vec<u8>)]) -> Result<(), String> {
        use base64::{Engine, engine::general_purpose::STANDARD};
        let mut batch = Vec::new();
        let mut size = 0;
        for (path, bytes) in files {
            let chunks: Vec<&[u8]> = if bytes.is_empty() {
                vec![&[]]
            } else {
                bytes.chunks(PUT_BATCH).collect()
            };
            for (index, chunk) in chunks.into_iter().enumerate() {
                if size + chunk.len() > PUT_BATCH && !batch.is_empty() {
                    self.request("put", json!({"root": root, "files": batch}))?;
                    batch = Vec::new();
                    size = 0;
                }
                size += chunk.len();
                batch.push(json!({
                    "path": path,
                    "data": STANDARD.encode(chunk),
                    "mode": 0o700,
                    "append": index > 0,
                }));
            }
        }
        if !batch.is_empty() {
            self.request("put", json!({"root": root, "files": batch}))?;
        }
        Ok(())
    }

    /// Runs a short remote command and returns its output, like `Command::output`.
    pub fn exec(
        &self,
        command: &str,
        args: &[&str],
        cwd: Option<&str>,
    ) -> Result<std::process::Output, String> {
        use base64::{Engine, engine::general_purpose::STANDARD};
        let reply = self.request(
            "exec",
            json!({"command": command, "args": args, "cwd": cwd}),
        )?;
        let invalid = "The remote machine returned an unreadable command result.";
        let bytes = |field: &str| {
            STANDARD
                .decode(reply[field].as_str().unwrap_or_default())
                .map_err(|_| invalid)
        };
        let code = reply["code"]
            .as_u64()
            .and_then(|code| u8::try_from(code).ok())
            .ok_or("The remote command was stopped before it finished.")?;
        Ok(std::process::Output {
            status: crate::remote_folders::posix_exit_status(code),
            stdout: bytes("stdout")?,
            stderr: bytes("stderr")?,
        })
    }

    pub fn remove(&self, root: &str, path: &str) -> Result<(), String> {
        self.request("remove", json!({"root": root, "path": path}))
            .map(drop)
    }

    pub fn send(&self, channel: &str, line: &str) -> Result<(), String> {
        self.writer.frame(&json!({"c": channel, "d": line}))
    }

    pub fn close_stdin(&self, channel: &str) -> Result<(), String> {
        self.writer.frame(&json!({"c": channel, "end": true}))
    }

    pub fn is_lost(&self) -> bool {
        self.routes.lock().map_or(true, |routes| routes.lost)
    }

    pub fn info(&self) -> &ServerInfo {
        &self.info
    }

    /// Lets remote programs reach a Windows program through the tunnel `key`.
    pub fn allow_tunnel(&self, key: String, process: Process) -> Result<(), String> {
        lock(&self.tunnels)?.insert(key, process);
        Ok(())
    }

    pub fn forget_tunnels<'a>(&self, keys: impl IntoIterator<Item = &'a String>) {
        if let Ok(mut tunnels) = self.tunnels.lock() {
            for key in keys {
                tunnels.remove(key);
            }
        }
    }

    /// Runs a short remote program and returns its first output line.
    pub fn output_line(&self, command: &str, args: &[&str]) -> Result<String, String> {
        let channel = format!("run/{}", self.next.fetch_add(1, Ordering::Relaxed));
        let output = self.spawn(
            &channel,
            &Process {
                command: command.into(),
                args: args.iter().map(|&arg| arg.into()).collect(),
                ..Process::default()
            },
        )?;
        match receive(&output)? {
            Event::Line(line) => Ok(line),
            _ => Err(format!("{command} didn't answer on the remote machine.")),
        }
    }

    pub fn kill(&self, channel: &str) -> Result<(), String> {
        self.request("kill", json!({"channel": channel})).map(drop)
    }

    /// Runs the remote engine through the server to confirm both work.
    pub fn check_engine(&self, version: &str) -> Result<(), String> {
        match self.output_line(&self.info.engine, &["--version"]) {
            Ok(line) if line.trim() == version => Ok(()),
            _ => Err("The Pi engine on the remote machine didn't start correctly. Reconnect to reinstall it.".into()),
        }
    }
}

fn receive<T>(receiver: &mpsc::Receiver<T>) -> Result<T, String> {
    let deadline = Instant::now() + REPLY_TIMEOUT;
    loop {
        super::connecting::check_cancelled()?;
        let remaining = deadline.saturating_duration_since(Instant::now());
        let tick = if super::connecting::cancelable() {
            remaining.min(Duration::from_millis(100))
        } else {
            remaining
        };
        match receiver.recv_timeout(tick) {
            Ok(reply) => return Ok(reply),
            Err(RecvTimeoutError::Timeout) if Instant::now() < deadline => (),
            Err(RecvTimeoutError::Timeout) => {
                return Err("The ARMETIQ server didn't respond in time.".into());
            }
            Err(RecvTimeoutError::Disconnected) => return Err(LOST.into()),
        }
    }
}

impl Drop for Connection {
    fn drop(&mut self) {
        if let Ok(child) = self.child.get_mut() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

fn route(stdout: impl BufRead, routes: &Mutex<Routes>, writer: &Arc<Writer>, tunnels: &Tunnels) {
    for line in stdout.lines() {
        let Ok(frame) = line
            .map_err(drop)
            .and_then(|line| serde_json::from_str::<Value>(&line).map_err(drop))
        else {
            break;
        };
        let Ok(mut routes) = routes.lock() else {
            return;
        };
        if let Some(id) = frame["id"].as_u64() {
            if let Some(reply) = routes.replies.remove(&id) {
                let _ = reply.send(match frame.get("e") {
                    Some(error) => Err(error.as_str().unwrap_or(LOST).to_owned()),
                    None => Ok(frame["r"].clone()),
                });
            }
        } else if let Some(channel) = frame["c"].as_str() {
            if let Some(line) = frame["d"].as_str() {
                if let Some(events) = routes.channels.get(channel) {
                    let _ = events.send(Event::Line(line.to_owned()));
                }
            } else if let Some(file) = frame.get("f") {
                if let Some(dir) = routes.mirrors.get(channel)
                    && let Err(error) = write_mirrored(dir, file)
                {
                    super::relay::mirror_failed(dir, &error);
                    routes.mirrors.remove(channel);
                }
            } else if let Some(open) = frame.get("open") {
                // Register before reading on, so lines that follow the opening reach the tunnel.
                let (events, receiver) = mpsc::channel();
                routes.channels.insert(channel.to_owned(), events);
                let key = match (open["kind"].as_str(), open["id"].as_str()) {
                    (Some("vault"), _) => Some("vault".to_owned()),
                    (Some("mcp"), Some(id)) => Some(format!("mcp/{id}")),
                    (Some("session"), Some(id)) => Some(format!("session/{id}")),
                    (Some("graph"), Some(id)) => Some(format!("graph/{id}")),
                    _ => None,
                };
                let process = key.and_then(|key| tunnels.lock().ok()?.get(&key).cloned());
                let (channel, writer) = (channel.to_owned(), writer.clone());
                thread::spawn(move || super::tunnel::serve(&channel, process, receiver, &writer));
            } else if frame.get("end").is_some() {
                // Dropping the sender ends the tunnel program's input.
                routes.channels.remove(channel);
            } else if frame.get("x").is_some()
                && let Some(events) = routes.channels.remove(channel)
            {
                routes.mirrors.remove(channel);
                let code = frame["x"]
                    .as_i64()
                    .and_then(|code| i32::try_from(code).ok());
                let _ = events.send(Event::Exit(code));
            }
        }
    }
    if let Ok(mut routes) = routes.lock() {
        routes.lost = true;
        routes.replies.clear();
        routes.mirrors.clear();
        for (_, events) in routes.channels.drain() {
            let _ = events.send(Event::Exit(None));
        }
    }
}

/// Writes one mirrored part `{path, offset, data}` into `dir`; earlier parts set the offset.
fn write_mirrored(dir: &Path, file: &Value) -> Result<(), String> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    use std::io::{Seek, SeekFrom};
    let invalid = "Invalid mirrored session file.";
    let relative = Path::new(file["path"].as_str().ok_or(invalid)?);
    if relative.as_os_str().is_empty()
        || relative.as_os_str().len() > 1024
        || !relative
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
    {
        return Err(invalid.into());
    }
    // Never replace desktop recovery files or telemetry with remote content.
    if crate::session_telemetry::is_telemetry_file(relative)
        || crate::session_recovery::desktop_only(relative)
    {
        return Ok(());
    }
    let offset = file["offset"].as_u64().ok_or(invalid)?;
    let data = STANDARD
        .decode(file["data"].as_str().ok_or(invalid)?)
        .map_err(|_| invalid)?;
    let path = dir.join(relative);
    let failed = |error: std::io::Error| format!("Could not save a session file: {error}");
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(failed)?;
    }
    let mut out = std::fs::OpenOptions::new()
        .write(true)
        .create(offset == 0)
        .truncate(offset == 0)
        .open(&path)
        .map_err(failed)?;
    if out.metadata().map_err(failed)?.len() != offset {
        return Err("The mirrored session file has missing or out-of-order bytes.".into());
    }
    out.seek(SeekFrom::Start(offset)).map_err(failed)?;
    out.write_all(&data).map_err(failed)
}

#[cfg(test)]
#[test]
fn mirror_cannot_replace_or_recreate_telemetry() {
    let dir = tempfile::tempdir().unwrap();
    let name = "history.telemetry.jsonl";
    let path = dir.path().join(name);
    let chunk = json!({"path": name, "offset": 0, "data": "YQ=="});
    std::fs::write(&path, b"local trace").unwrap();
    write_mirrored(dir.path(), &chunk).unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), b"local trace");
    std::fs::remove_file(&path).unwrap();
    write_mirrored(dir.path(), &chunk).unwrap();
    assert!(!path.exists());
}

#[cfg(test)]
#[test]
fn mirrored_appends_require_the_current_file_length() {
    let dir = tempfile::tempdir().unwrap();
    let chunk = |offset| json!({"path": "history", "offset": offset, "data": "YQ=="});
    write_mirrored(dir.path(), &chunk(0)).unwrap();
    assert!(write_mirrored(dir.path(), &chunk(2)).is_err());
    write_mirrored(dir.path(), &chunk(1)).unwrap();
    assert!(write_mirrored(dir.path(), &chunk(1)).is_err());
    assert_eq!(std::fs::read(dir.path().join("history")).unwrap(), b"aa");
}

#[cfg(all(test, windows))]
#[path = "connection_tests.rs"]
mod tests;
