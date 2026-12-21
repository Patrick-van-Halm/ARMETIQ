//! Starts a session's Pi engine. A WSL folder (`\\wsl.localhost\<distro>\...`) runs its engine
//! in Linux through the ARMETIQ server; every other folder runs it locally.
//!
//! Windows paths in the engine's arguments and settings become remote paths. In WSL, WSL folders
//! map to their Linux path and drives map through the automount (`/mnt/c/...`). Over SSH, the
//! files are copied and the session folder is mirrored back (see `relay.rs`).

use super::{
    connection::{Connection, Event, Process},
    mcp,
    relay::{self, Relay, Uploads},
};
use crate::{agent_runtime, stack_target::Target};
use semver::Version;
use std::{
    collections::HashMap,
    ffi::OsStr,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    process::{Child, Command},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc::Receiver,
    },
};

pub type EngineStdin = Box<dyn Write + Send>;
pub type EngineStdout = Box<dyn Read + Send>;

pub enum EngineChild {
    Local(Child),
    Remote(RemoteChild),
}

pub struct RemoteChild {
    agent_pins: AgentPins,
    connection: Arc<Connection>,
    extension_dir: String,
    channel: String,
    exited: Arc<AtomicBool>,
    /// Tunnels to programs on Windows that belong to this session.
    tunnels: Vec<String>,
    /// The live settings-sync registration owned by this child.
    _synced: Option<relay::SessionWatch>,
}

impl Drop for RemoteChild {
    fn drop(&mut self) {
        self.connection.forget_tunnels(&self.tunnels);
    }
}

type AgentPins = HashMap<&'static str, Option<Version>>;

fn agent_pins(app_data: &Path) -> AgentPins {
    agent_runtime::AGENTS
        .iter()
        .map(|agent| {
            (
                agent.provider,
                agent_runtime::agent(app_data, agent).map(|(version, _)| version),
            )
        })
        .collect()
}

fn stale_agent_pin(pins: &AgentPins, app_data: &Path, provider: Option<&str>) -> bool {
    agent_runtime::AGENTS
        .iter()
        .filter(|agent| provider.is_none_or(|id| id == agent.provider))
        .any(|agent| {
            let current = agent_runtime::agent(app_data, agent).map(|(version, _)| version);
            pins.get(agent.provider) != Some(&current)
        })
}

impl EngineChild {
    pub(crate) fn stale_agent_pin(&self, app_data: &Path, provider: Option<&str>) -> bool {
        matches!(self, Self::Remote(child) if stale_agent_pin(&child.agent_pins, app_data, provider))
    }

    pub fn remote_extension_dir(&self) -> Option<&str> {
        match self {
            Self::Local(_) => None,
            Self::Remote(child) => Some(&child.extension_dir),
        }
    }

    pub fn has_exited(&mut self) -> io::Result<bool> {
        match self {
            Self::Local(child) => child.try_wait().map(|status| status.is_some()),
            Self::Remote(child) => Ok(child.exited.load(Ordering::Acquire)),
        }
    }

    pub fn stop(&mut self) {
        match self {
            Self::Local(child) => {
                let _ = child.kill();
                let _ = child.wait();
            }
            Self::Remote(child) => {
                if !child.exited.load(Ordering::Acquire) {
                    let _ = child.connection.kill(&child.channel);
                }
            }
        }
    }
}

struct RemoteStdin {
    connection: Arc<Connection>,
    channel: String,
    buffer: Vec<u8>,
}

impl Write for RemoteStdin {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.buffer.extend_from_slice(bytes);
        while let Some(end) = self.buffer.iter().position(|&byte| byte == b'\n') {
            let line: Vec<u8> = self.buffer.drain(..=end).collect();
            let line = std::str::from_utf8(&line[..end])
                .map_err(|_| io::Error::other("Engine commands must be UTF-8."))?;
            self.connection
                .send(&self.channel, line)
                .map_err(io::Error::other)?;
        }
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl Drop for RemoteStdin {
    fn drop(&mut self) {
        let _ = self.connection.close_stdin(&self.channel);
    }
}

struct RemoteStdout {
    events: Receiver<Event>,
    pending: Vec<u8>,
    exited: Arc<AtomicBool>,
}

impl Read for RemoteStdout {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        if self.pending.is_empty() {
            match self.events.recv() {
                Ok(Event::Line(line)) => {
                    self.pending = line.into_bytes();
                    self.pending.push(b'\n');
                }
                Ok(Event::Exit(_)) | Err(_) => {
                    self.exited.store(true, Ordering::Release);
                    return Ok(0);
                }
            }
        }
        let count = out.len().min(self.pending.len());
        out[..count].copy_from_slice(&self.pending[..count]);
        self.pending.drain(..count);
        Ok(count)
    }
}

/// The distribution and Linux path of a `\\wsl.localhost\` or `\\wsl$\` folder.
pub fn wsl_location(path: &Path) -> Option<(String, String)> {
    let text = path.to_str()?;
    let rest = text
        .strip_prefix(r"\\?\UNC\")
        .or_else(|| text.strip_prefix(r"\\"))?;
    let (host, rest) = rest.split_once('\\')?;
    if !host.eq_ignore_ascii_case("wsl.localhost") && !host.eq_ignore_ascii_case("wsl$") {
        return None;
    }
    let (distro, rest) = rest.split_once('\\').unwrap_or((rest, ""));
    if distro.is_empty() {
        return None;
    }
    let rest = rest.trim_end_matches('\\').replace('\\', "/");
    Some((distro.to_owned(), format!("/{rest}")))
}

/// One ARMETIQ server connection per target, shared by its sessions.
pub(super) struct Remote {
    pub(super) connection: Arc<Connection>,
    /// WSL only: the automount root, such as `/mnt/`.
    mount: Option<String>,
    /// SSH only: files already copied over this connection.
    uploads: Uploads,
    version: String,
}

static REMOTES: Mutex<Option<HashMap<String, Arc<Remote>>>> = Mutex::new(None);

pub(super) fn connect(app_data: &Path, target: &Target) -> Result<Arc<Remote>, String> {
    let key = serde_json::to_string(target).map_err(|err| err.to_string())?;
    let mut remotes = REMOTES
        .lock()
        .map_err(|_| "The ARMETIQ server connections are unavailable. Restart ARMETIQ.")?;
    let remotes = remotes.get_or_insert_default();
    let version = crate::installer::installed_version(app_data)?
        .ok_or("Install the Pi engine in ARMETIQ before connecting to a remote machine.")?
        .to_string();
    if let Some(remote) = remotes.get(&key)
        && remote.version == version
        && !remote.connection.is_lost()
    {
        return Ok(remote.clone());
    }
    let _connecting = super::connecting::report(target);
    let prepared = super::prepare(app_data, target)?;
    super::connecting::check_cancelled()?;
    super::connecting::step("Starting the ARMETIQ server…");
    let connection = Arc::new(Connection::open(&prepared, target, &app_data.join("ssh"))?);
    let mount = match target {
        Target::Wsl { .. } => Some(
            connection
                .output_line("wslpath", &["-u", r"C:\"])?
                .strip_suffix("c/")
                .filter(|root| root.starts_with('/'))
                .ok_or("Could not find where WSL mounts Windows drives.")?
                .to_owned(),
        ),
        _ => None,
    };
    super::connecting::check_cancelled()?;
    let remote = Arc::new(Remote {
        connection,
        mount,
        uploads: Uploads::default(),
        version: prepared.version,
    });
    remotes.insert(key, remote.clone());
    Ok(remote)
}

/// How a session's Windows paths reach the remote engine.
enum Paths<'a> {
    Wsl { distro: &'a str, mount: &'a str },
    Ssh(Relay<'a>),
}

impl Paths<'_> {
    fn map(&self, value: &str) -> Result<String, String> {
        match self {
            Self::Wsl { distro, mount } => Ok(to_linux(value, distro, mount)),
            Self::Ssh(relay) => relay.map(value),
        }
    }

    fn map_all(&self, values: impl IntoIterator<Item = String>) -> Result<Vec<String>, String> {
        values.into_iter().map(|value| self.map(&value)).collect()
    }
}

fn to_linux(value: &str, distro: &str, mount: &str) -> String {
    if let Some((owner, path)) = wsl_location(Path::new(value))
        && owner.eq_ignore_ascii_case(distro)
    {
        return path;
    }
    let plain = value.strip_prefix(r"\\?\").unwrap_or(value);
    match plain.as_bytes() {
        [drive, b':', b'\\', ..] if drive.is_ascii_alphabetic() => format!(
            "{mount}{}/{}",
            drive.to_ascii_lowercase() as char,
            plain[3..].replace('\\', "/")
        ),
        _ => value.to_owned(),
    }
}

fn text(value: &OsStr) -> Result<String, String> {
    value
        .to_str()
        .map(str::to_owned)
        .ok_or_else(|| "An engine setting is not valid Unicode.".into())
}

fn setting<'a>(command: &'a Command, name: &str) -> Option<&'a OsStr> {
    command
        .get_envs()
        .find_map(|(key, value)| (key == name).then_some(value).flatten())
}

fn graph_process(command: &Command) -> Result<Option<Process>, String> {
    let (Some(helper), Some(trust)) = (
        setting(command, "ARMETIQ_GRAPH_HELPER"),
        setting(command, "ARMETIQ_GRAPH_TRUST_DIR"),
    ) else {
        return Ok(None);
    };
    // Lock the host helper to the assigned target and checkout, not the remote Pi cwd.
    let (name, value) = if let Some(repo) = setting(command, "ARMETIQ_GRAPH_REPO") {
        ("ARMETIQ_GRAPH_REPO", repo)
    } else if let Some(cwd) = command.get_current_dir() {
        ("ARMETIQ_GRAPH_CWD", cwd.as_os_str())
    } else {
        return Ok(None);
    };
    Ok(Some(Process {
        command: text(helper)?,
        args: vec!["--armetiq-code-graph".into()],
        cwd: None,
        env: [
            (name.into(), text(value)?),
            ("ARMETIQ_GRAPH_TRUST_DIR".into(), text(trust)?),
        ]
        .into(),
    }))
}

pub(crate) fn spawn_remote(
    app_data: &Path,
    command: &Command,
    target: &Target,
    cwd: String,
    scratch: &Path,
) -> Result<(EngineChild, EngineStdin, EngineStdout), String> {
    let remote = connect(app_data, target)?;
    let connection = remote.connection.clone();
    let args = command
        .get_args()
        .map(text)
        .collect::<Result<Vec<_>, _>>()?;
    let session_dir = args
        .iter()
        .position(|arg| arg == "--session-dir")
        .and_then(|index| args.get(index + 1))
        .map(PathBuf::from);
    let paths = match (target, &remote.mount) {
        (Target::Wsl { distro }, Some(mount)) => Paths::Wsl { distro, mount },
        (Target::Ssh { .. }, _) => Paths::Ssh(Relay::new(
            &connection,
            &remote.uploads,
            scratch,
            session_dir.as_deref(),
        )),
        _ => return Err("Choose a WSL or SSH target for the ARMETIQ server.".into()),
    };
    let engine = connection.info().engine.clone();
    let install = engine
        .rsplit_once('/')
        .map_or("/", |(dir, _)| dir)
        .to_owned();
    let graph = graph_process(command)?;
    #[cfg(windows)]
    let terra_vault = setting(command, crate::credential_vault::TERRA_VAULT_ENV);
    #[cfg(not(windows))]
    let terra_vault: Option<&OsStr> = None;
    // Keys stay on Windows: the engine asks the Windows vault through an ARMETIQ server tunnel.
    if terra_vault.is_none()
        && let (Some(vault), Some(credentials)) = (
            setting(command, "ARMETIQ_VAULT_EXE"),
            setting(command, "ARMETIQ_CREDENTIAL_DIR"),
        )
    {
        connection.allow_tunnel(
            "vault".into(),
            Process {
                command: text(vault)?,
                args: vec!["--armetiq-credential-vault".into()],
                cwd: None,
                env: [("ARMETIQ_CREDENTIAL_DIR".into(), text(credentials)?)].into(),
            },
        )?;
    }
    let mut tunnels = Vec::new();
    let mut env = std::collections::BTreeMap::new();
    for (name, value) in command.get_envs() {
        let (name, Some(value)) = (text(name)?, value) else {
            continue;
        };
        let value = match name.as_str() {
            "ARMETIQ_CREDENTIAL_DIR"
            | "ARMETIQ_STACK_TERRA_VAULT_DIR"
            | "ARMETIQ_VAULT_TERRA_READ_ONLY"
            | "ARMETIQ_GRAPH_HELPER"
            | "ARMETIQ_GRAPH_TRUST_DIR"
            | "ARMETIQ_GRAPH_CWD"
            | "ARMETIQ_GRAPH_REPO"
            | "ARMETIQ_GRAPH_TUNNEL" => continue,
            local if crate::issue_tracker::remote::LOCAL_ONLY_ENV.contains(&local) => continue,
            "ARMETIQ_VAULT_EXE" => connection.info().vault.clone(),
            mcp::SERVERS_ENV => {
                let home = std::env::home_dir().ok_or("Could not find your home folder.")?;
                let (servers, keys) = mcp::prepare(Path::new(value), &connection, &home)?;
                tunnels = keys;
                env.insert(mcp::ENGINE_ENV.into(), servers);
                continue;
            }
            "ARMETIQ_PI_INSTALL" => install.clone(),
            "ARMETIQ_PROCESS_OWNERS_DIR" | "ARMETIQ_USAGE_FILE" | "ARMETIQ_MEMORY_DIR"
                if name != "ARMETIQ_MEMORY_DIR" || matches!(target, Target::Ssh { .. }) =>
            {
                let base = connection
                    .info()
                    .sessions
                    .strip_suffix("/sessions")
                    .ok_or("The remote data directory is unavailable.")?;
                let path = match name.as_str() {
                    "ARMETIQ_MEMORY_DIR" => "memory",
                    "ARMETIQ_USAGE_FILE" => "provider-usage.json",
                    _ => "process-owners",
                };
                format!("{base}/{path}")
            }
            "ARMETIQ_SUBAGENT_ARGS" => {
                // Subagents start the engine with the session's own arguments.
                let file = Path::new(value);
                let failed = "Could not prepare subagents for the remote session.";
                let saved: Vec<String> = std::fs::read(file)
                    .ok()
                    .and_then(|bytes| serde_json::from_slice(&bytes).ok())
                    .ok_or(failed)?;
                let bytes = serde_json::to_vec(&paths.map_all(saved)?).map_err(|_| failed)?;
                std::fs::write(file, bytes).map_err(|err| format!("{failed} {err}"))?;
                paths.map(&text(value)?)?
            }
            _ => paths.map(&text(value)?)?,
        };
        env.insert(name, value);
    }
    // ACP agents install and run on the remote machine, at the version Windows runs if any.
    let agent_pins = agent_pins(app_data);
    let agents: serde_json::Map<_, _> = agent_runtime::AGENTS
        .iter()
        .map(|item| {
            let version = agent_pins[item.provider].as_ref().map(ToString::to_string);
            (
                item.id.to_owned(),
                serde_json::json!({ "package": item.package, "version": version }),
            )
        })
        .collect();
    env.insert(
        "ARMETIQ_REMOTE_AGENTS".into(),
        serde_json::json!({
            "dir": format!("{}/.armetiq-server/agents", connection.info().home.trim_end_matches('/')),
            "agents": agents,
        })
        .to_string(),
    );
    // Standalone remote sessions retain their workspace-specific sign-in. Stack workers
    // use credentials already configured on the target rather than exporting host tokens.
    if !env.contains_key("ARMETIQ_SUBAGENT_ROLE") {
        for (name, value) in crate::issue_tracker::remote::session_env(
            app_data,
            target,
            &connection.info().home,
            || connection.output_line("printenv", &["PATH"]),
        ) {
            env.entry(name).or_insert(value);
        }
    }
    // Over SSH, `read_session` reads other sessions on Windows: Pi runs `session-source.js` there.
    if let (Paths::Ssh(_), Some(dir)) = (&paths, &session_dir)
        && scratch.join("session-source.js").is_file()
    {
        let id = uuid::Uuid::new_v4().to_string();
        let key = format!("session/{id}");
        connection.allow_tunnel(
            key.clone(),
            Process {
                command: text(command.get_program())?,
                args: vec![
                    text(scratch.join("session-source.js").as_os_str())?,
                    text(dir.as_os_str())?,
                ],
                cwd: None,
                env: [("BUN_BE_BUN".into(), "1".into())].into(),
            },
        )?;
        tunnels.push(key);
        env.insert("ARMETIQ_SESSION_TUNNEL".into(), id);
    }
    let extension_dir = paths.map(&text(scratch.as_os_str())?)?;
    let args = paths.map_all(args)?;
    let channel = format!("rpc/{}", uuid::Uuid::new_v4());
    let (options, mirror_to) = match &paths {
        Paths::Ssh(relay) => {
            relay.finish()?;
            let session = relay.session();
            (
                serde_json::json!({
                    "mirror": session.map(|(_, relative)| relative),
                    "cleanup": [{"root": "files", "path": relay.scratch()}],
                }),
                session.map(|(dir, _)| dir.clone()),
            )
        }
        Paths::Wsl { .. } => (serde_json::json!({}), None),
    };
    let synced = match (&paths, &mirror_to) {
        (Paths::Ssh(relay), Some(dir)) => relay
            .session()
            .map(|(_, relative)| relay::watch_session(dir.clone(), &connection, relative.clone())),
        _ => None,
    };
    if let Some(graph) = graph {
        let id = uuid::Uuid::new_v4().to_string();
        let key = format!("graph/{id}");
        connection.allow_tunnel(key.clone(), graph)?;
        tunnels.push(key);
        env.insert("ARMETIQ_GRAPH_TUNNEL".into(), id);
    }
    if env.contains_key("ARMETIQ_SESSION_TUNNEL") || env.contains_key("ARMETIQ_GRAPH_TUNNEL") {
        let info = connection.info();
        env.insert("ARMETIQ_SERVER_BRIDGE".into(), info.bridge.clone());
        env.insert("ARMETIQ_SERVER_SOCKET".into(), info.socket.clone());
        env.insert("ARMETIQ_SERVER_TOKEN".into(), info.token.clone());
    }
    // The benchmark stack relay owns a dedicated connection; its shim uses the existing vault key.
    #[cfg(windows)]
    if let Some(dir) = terra_vault {
        let vault = setting(command, "ARMETIQ_VAULT_EXE")
            .ok_or("The benchmark vault helper is unavailable.")?;
        let key = "vault".to_owned();
        connection.allow_tunnel(
            key.clone(),
            Process {
                command: text(vault)?,
                args: vec!["--armetiq-credential-vault".into()],
                cwd: None,
                env: [
                    ("ARMETIQ_CREDENTIAL_DIR".into(), text(dir)?),
                    (
                        crate::credential_vault::TERRA_VAULT_SCOPE_ENV.into(),
                        "1".into(),
                    ),
                ]
                .into(),
            },
        )?;
        tunnels.push(key);
    }
    let events = connection
        .spawn_with(
            &channel,
            &Process {
                command: engine,
                args,
                cwd: Some(cwd),
                env,
            },
            options,
            mirror_to,
        )
        .inspect_err(|_| {
            connection.forget_tunnels(&tunnels);
        })?;
    let exited = Arc::new(AtomicBool::new(false));
    Ok((
        EngineChild::Remote(RemoteChild {
            agent_pins,
            connection: connection.clone(),
            extension_dir,
            channel: channel.clone(),
            exited: exited.clone(),
            tunnels,
            _synced: synced,
        }),
        Box::new(RemoteStdin {
            connection,
            channel,
            buffer: Vec::new(),
        }),
        Box::new(RemoteStdout {
            events,
            pending: Vec::new(),
            exited,
        }),
    ))
}

/// Starts the engine command, in Linux when `cwd` is a WSL folder. `scratch` is the folder
/// holding the session's generated extension and settings files. Only a local engine returns
/// its stderr; the caller must drain it.
pub fn spawn_engine(
    app_data: &Path,
    mut command: Command,
    cwd: Option<&Path>,
    scratch: &Path,
) -> Result<(EngineChild, EngineStdin, EngineStdout, Option<EngineStdout>), String> {
    let remote = |spawned: (EngineChild, EngineStdin, EngineStdout)| {
        let (child, stdin, stdout) = spawned;
        (child, stdin, stdout, None)
    };
    if let Some((distro, path)) = cwd.and_then(wsl_location) {
        return spawn_remote(app_data, &command, &Target::Wsl { distro }, path, scratch)
            .map(remote);
    }
    if let Some((target, path)) = cwd
        .map(super::ssh_workspace::target_for)
        .transpose()?
        .flatten()
    {
        return spawn_remote(app_data, &command, &target, path, scratch).map(remote);
    }
    let mut child = command
        .env("PI_CODING_AGENT_DIR", app_data.join("pi-agent"))
        .env("ARMETIQ_LSP_TOOLS_DIR", app_data.join("language-servers"))
        .env(
            "ARMETIQ_PROCESS_OWNERS_DIR",
            app_data.join("process-owners"),
        )
        .spawn()
        .map_err(|err| format!("Could not launch the Pi engine: {err}"))?;
    let stdin = child.stdin.take().expect("Pi stdin is piped");
    let stdout = child.stdout.take().expect("Pi stdout is piped");
    let stderr = child
        .stderr
        .take()
        .map(|stderr| Box::new(stderr) as EngineStdout);
    Ok((
        EngineChild::Local(child),
        Box::new(stdin),
        Box::new(stdout),
        stderr,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stale_remote_agent_pin_invalidates_a_spare_or_a_switch_to_that_provider() {
        let data = tempfile::tempdir().unwrap();
        let agent = agent_runtime::CLAUDE;
        let unpinned = agent_pins(data.path());
        assert!(!stale_agent_pin(&unpinned, data.path(), None));
        let install = |version| {
            let entry = data.path().join(format!(
                "agents/{}-v{version}/node_modules/{}/dist/index.js",
                agent.id, agent.package
            ));
            std::fs::create_dir_all(entry.parent().unwrap()).unwrap();
            std::fs::write(entry, "// installed agent fixture").unwrap();
        };
        install("1.0.0");
        let original = agent_pins(data.path());
        assert!(stale_agent_pin(&unpinned, data.path(), None));
        assert!(!stale_agent_pin(
            &original,
            data.path(),
            Some(agent.provider)
        ));
        install("1.1.0");
        assert!(stale_agent_pin(&original, data.path(), None));
        assert!(!stale_agent_pin(
            &original,
            data.path(),
            Some("openai-codex")
        ));
        assert!(stale_agent_pin(
            &original,
            data.path(),
            Some(agent.provider)
        ));
        assert!(!stale_agent_pin(
            &agent_pins(data.path()),
            data.path(),
            None
        ));
    }

    #[test]
    fn graph_tunnel_locks_the_host_workspace() {
        let cwd = r"\\wsl.localhost\Ubuntu\home\me\app";
        let helper = r"C:\ARMETIQ\armetiq.exe";
        let trust = r"C:\ARMETIQ\ssh";
        let mut command = Command::new("pi");
        command
            .env("ARMETIQ_GRAPH_HELPER", helper)
            .env("ARMETIQ_GRAPH_TRUST_DIR", trust)
            .env("ARMETIQ_GRAPH_CWD", "/different/workspace");
        assert_eq!(graph_process(&command).unwrap(), None);

        command.current_dir(cwd);
        let graph = graph_process(&command).unwrap().unwrap();
        assert_eq!(graph.command, helper);
        assert_eq!(graph.args, ["--armetiq-code-graph"]);
        assert_eq!(graph.cwd, None);
        assert_eq!(graph.env["ARMETIQ_GRAPH_CWD"], cwd);
        assert_eq!(graph.env["ARMETIQ_GRAPH_TRUST_DIR"], trust);
    }

    #[test]
    fn maps_windows_and_wsl_paths_to_linux() {
        assert_eq!(
            wsl_location(Path::new(r"\\?\UNC\wsl.localhost\Ubuntu\home\me\app")),
            Some(("Ubuntu".into(), "/home/me/app".into()))
        );
        assert_eq!(
            wsl_location(Path::new(r"\\wsl$\Ubuntu\")),
            Some(("Ubuntu".into(), "/".into()))
        );
        assert_eq!(wsl_location(Path::new(r"\\server\share\x")), None);
        assert_eq!(wsl_location(Path::new(r"C:\Users")), None);

        let mount = "/mnt/";
        assert_eq!(
            to_linux(r"\\?\C:\Users\Me\AppData\x.js", "Ubuntu", mount),
            "/mnt/c/Users/Me/AppData/x.js"
        );
        assert_eq!(
            to_linux(r"\\wsl.localhost\Ubuntu\home\me", "Ubuntu", mount),
            "/home/me"
        );
        // Another distribution's files aren't reachable by path.
        assert_eq!(
            to_linux(r"\\wsl.localhost\Debian\home", "Ubuntu", mount),
            r"\\wsl.localhost\Debian\home"
        );
        assert_eq!(to_linux("--mode", "Ubuntu", mount), "--mode");
        let paths = Paths::Wsl {
            distro: "Ubuntu",
            mount,
        };
        assert_eq!(
            paths
                .map_all(["-e", r"C:\t\a.js", "--mode"].map(String::from))
                .unwrap(),
            ["-e", "/mnt/c/t/a.js", "--mode"]
        );
    }
}

#[cfg(all(test, windows))]
#[path = "ssh_tests.rs"]
mod ssh_tests;
