// Installs and updates the Node.js runtime and the ACP agents that run on it.
use crate::installer::{check_executable, extract_zip, is_reparse_point, publish};
use reqwest::blocking::Client;
use reqwest::redirect::Policy;
use semver::Version;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{self, Read, Seek};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const NODE_DIST: &str = "https://nodejs.org/dist";
const NODE_MIN_MAJOR: u64 = 22;
const MAX_INDEX: u64 = 8 * 1024 * 1024;
const MAX_NODE_ARCHIVE: u64 = 128 * 1024 * 1024;

pub struct Agent {
    pub id: &'static str,
    pub package: &'static str,
    pub label: &'static str,
    // The Pi provider this agent serves. The agent installs only once this provider is used.
    pub provider: &'static str,
    pub product: &'static str,
}

pub const CLAUDE: Agent = Agent {
    id: "claude-agent-acp",
    package: "@agentclientprotocol/claude-agent-acp",
    label: "Claude agent",
    provider: "claude-code",
    product: "Claude",
};

pub fn for_provider(provider: &str) -> Option<&'static Agent> {
    AGENTS
        .iter()
        .copied()
        .find(|agent| agent.provider == provider)
}

pub fn by_id(id: &str) -> Option<&'static Agent> {
    AGENTS.iter().copied().find(|agent| agent.id == id)
}

pub const AGENTS: [&Agent; 1] = [&CLAUDE];

fn runtime_dir(app_data: &Path) -> PathBuf {
    app_data.join("runtime")
}

fn agents_dir(app_data: &Path) -> PathBuf {
    app_data.join("agents")
}

// The newest complete install in `dir` whose folder is `<prefix><version>` and that has `file`.
fn newest(dir: &Path, prefix: &str, file: &str) -> Option<(Version, PathBuf)> {
    fs::read_dir(dir)
        .ok()?
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name();
            let version = Version::parse(name.to_str()?.strip_prefix(prefix)?).ok()?;
            let path = entry.path().join(file);
            let metadata = fs::symlink_metadata(&path).ok()?;
            (metadata.is_file() && !is_reparse_point(&metadata)).then_some((version, path))
        })
        .max_by(|(a, _), (b, _)| a.cmp_precedence(b))
}

pub fn node(app_data: &Path) -> Option<(Version, PathBuf)> {
    newest(&runtime_dir(app_data), "node-v", "node.exe")
}

fn entry_path(agent: &Agent) -> String {
    format!("node_modules/{}/dist/index.js", agent.package)
}

pub fn agent(app_data: &Path, agent: &Agent) -> Option<(Version, PathBuf)> {
    newest(
        &agents_dir(app_data),
        &format!("{}-v", agent.id),
        &entry_path(agent),
    )
}

pub fn manifest_path(app_data: &Path) -> PathBuf {
    agents_dir(app_data).join("installed.json")
}

// Tells the Pi engine where each installed agent and the runtime are, and why an agent
// couldn't be installed. Pi reads it each time it needs an agent, so no restart is needed.
pub fn write_manifest(app_data: &Path, failures: &[(&str, String)]) -> Result<(), String> {
    let node = node(app_data).map(|(_, path)| path);
    let agents: serde_json::Map<_, _> = AGENTS
        .iter()
        .filter_map(|item| {
            let node = node.as_ref()?;
            let (version, entry) = agent(app_data, item)?;
            Some((
                item.id.to_string(),
                serde_json::json!({ "node": node, "entry": entry, "version": version.to_string() }),
            ))
        })
        .collect();
    let failures: serde_json::Map<_, _> = failures
        .iter()
        .map(|(id, message)| (id.to_string(), serde_json::Value::from(message.as_str())))
        .collect();
    let dir = agents_dir(app_data);
    fs::create_dir_all(&dir)
        .map_err(|error| format!("Cannot create the agents folder: {error}"))?;
    let mut file = tempfile::NamedTempFile::new_in(&dir)
        .map_err(|error| format!("Cannot record installed agents: {error}"))?;
    io::Write::write_all(
        &mut file,
        serde_json::json!({ "agents": agents, "failures": failures })
            .to_string()
            .as_bytes(),
    )
    .map_err(|error| format!("Cannot record installed agents: {error}"))?;
    file.persist(manifest_path(app_data))
        .map(|_| ())
        .map_err(|error| format!("Cannot record installed agents: {error}"))
}

fn client() -> Result<Client, String> {
    Client::builder()
        .user_agent("Armetiq-Updater")
        .use_rustls_tls()
        .https_only(true)
        .referer(false)
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .build()
        .map_err(|error| format!("Cannot create the update client: {error}"))
}

fn fetch(client: &Client, url: &str, limit: u64, timeout: u64) -> Result<Vec<u8>, String> {
    let response = client
        .get(url)
        .header(reqwest::header::ACCEPT_ENCODING, "identity")
        .timeout(Duration::from_secs(timeout))
        .send()
        .map_err(|error| format!("Cannot reach the update server: {}", error.without_url()))?;
    if response.status() != reqwest::StatusCode::OK {
        return Err(format!(
            "The update server answered HTTP {}.",
            response.status()
        ));
    }
    let mut body = Vec::new();
    response
        .take(limit + 1)
        .read_to_end(&mut body)
        .map_err(|error| format!("Cannot download the update: {}.", error.kind()))?;
    if body.len() as u64 > limit {
        return Err("The update download is larger than expected.".into());
    }
    Ok(body)
}

fn stable(version: &str) -> Result<Version, String> {
    let version = Version::parse(version.trim().trim_start_matches('v'))
        .map_err(|_| "The update server sent an invalid version.")?;
    if version.pre.is_empty() {
        Ok(version)
    } else {
        Err("Expected a stable release.".into())
    }
}

// The newest long-term-support Node.js release with a Windows x64 ZIP.
pub fn latest_node() -> Result<Version, String> {
    #[derive(Deserialize)]
    struct Release {
        version: String,
        files: Vec<String>,
        lts: serde_json::Value,
    }
    let index = fetch(
        &client()?,
        &format!("{NODE_DIST}/index.json"),
        MAX_INDEX,
        30,
    )?;
    let releases: Vec<Release> =
        serde_json::from_slice(&index).map_err(|_| "Cannot read the Node.js release list.")?;
    releases
        .into_iter()
        .filter(|release| {
            release.lts.is_string() && release.files.iter().any(|f| f == "win-x64-zip")
        })
        .filter_map(|release| stable(&release.version).ok())
        .filter(|version| version.major >= NODE_MIN_MAJOR)
        .max_by(|a, b| a.cmp_precedence(b))
        .ok_or_else(|| "No suitable Node.js release was found.".into())
}

pub fn install_node(app_data: &Path, version: &Version) -> Result<(), String> {
    let client = client()?;
    let folder = format!("node-v{version}-win-x64");
    let archive_name = format!("{folder}.zip");
    let sums = fetch(
        &client,
        &format!("{NODE_DIST}/v{version}/SHASUMS256.txt"),
        256 * 1024,
        30,
    )?;
    let sums = String::from_utf8(sums).map_err(|_| "Node.js checksums are not text.")?;
    let expected = sums
        .lines()
        .find_map(|line| {
            let (hash, name) = line.split_once("  ")?;
            (name == archive_name).then_some(hash)
        })
        .filter(|hash| hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or("Node.js checksums don't list the Windows x64 download.")?;

    let dir = runtime_dir(app_data);
    fs::create_dir_all(&dir)
        .map_err(|error| format!("Cannot create the runtime folder: {error}"))?;
    let dir = fs::canonicalize(&dir)
        .map_err(|error| format!("Cannot resolve the runtime folder: {error}"))?;
    let stage =
        tempfile::tempdir_in(&dir).map_err(|error| format!("Cannot stage Node.js: {error}"))?;
    let bytes = fetch(
        &client,
        &format!("{NODE_DIST}/v{version}/{archive_name}"),
        MAX_NODE_ARCHIVE,
        600,
    )?;
    if !format!("{:x}", Sha256::digest(&bytes)).eq_ignore_ascii_case(expected) {
        return Err("The Node.js download doesn't match its published checksum.".into());
    }
    let mut archive = tempfile::tempfile_in(stage.path())
        .map_err(|error| format!("Cannot stage Node.js: {error}"))?;
    io::copy(&mut bytes.as_slice(), &mut archive)
        .and_then(|_| archive.rewind())
        .map_err(|error| format!("Cannot stage Node.js: {error}"))?;
    let staged = stage.path().join("node");
    fs::create_dir(&staged).map_err(|error| format!("Cannot stage Node.js: {error}"))?;
    extract_zip(archive, &staged, &format!("{folder}/"), "Node.js")?;
    let exe = staged.join("node.exe");
    check_executable(&exe)?;
    let reported = run(Command::new(&exe).arg("--version"), Duration::from_secs(30))?;
    if stable(&reported)? != *version {
        return Err("The downloaded Node.js reports a different version.".into());
    }
    publish(&staged, &dir.join(format!("node-v{version}")))
        .map_err(|error| format!("Cannot finish installing Node.js: {error}"))
}

pub fn latest_agent(agent: &Agent) -> Result<Version, String> {
    #[derive(Deserialize)]
    struct Manifest {
        version: String,
    }
    // aislop-ignore-next-line ai-slop/hardcoded-url -- public npm registry, same in every environment
    let url = format!("https://registry.npmjs.org/{}/latest", agent.package);
    let manifest: Manifest = serde_json::from_slice(&fetch(&client()?, &url, MAX_INDEX, 30)?)
        .map_err(|_| format!("Cannot read the {} release.", agent.label))?;
    stable(&manifest.version)
}

// Installs one agent version with the managed Node.js's own npm. npm checks each package
// against the integrity hash the registry publishes. Install scripts never run.
pub fn install_agent(app_data: &Path, item: &Agent, version: &Version) -> Result<(), String> {
    let (_, node) = node(app_data).ok_or("Node.js is not installed yet.")?;
    let npm = node
        .parent()
        .ok_or("Node.js is incomplete.")?
        .join("node_modules/npm/bin/npm-cli.js");
    let dir = agents_dir(app_data);
    fs::create_dir_all(&dir)
        .map_err(|error| format!("Cannot create the agents folder: {error}"))?;
    let dir = fs::canonicalize(&dir)
        .map_err(|error| format!("Cannot resolve the agents folder: {error}"))?;
    let stage = tempfile::tempdir_in(&dir)
        .map_err(|error| format!("Cannot stage the {}: {error}", item.label))?;
    // npm can't handle the `\\?\` paths that canonicalize returns on Windows.
    let root = PathBuf::from(
        stage
            .path()
            .to_string_lossy()
            .trim_start_matches(r"\\?\")
            .to_string(),
    );
    let staged = root.join("agent");
    let config = root.join("npmrc");
    fs::create_dir(&staged)
        .and_then(|()| fs::write(&config, ""))
        .map_err(|error| format!("Cannot stage the {}: {error}", item.label))?;
    let mut command = Command::new(&node);
    command
        .arg(npm)
        .args([
            "install",
            "--omit=dev",
            "--ignore-scripts",
            "--no-audit",
            "--no-fund",
            "--no-package-lock",
        ])
        .arg("--prefix")
        .arg(&staged)
        .arg("--userconfig")
        .arg(&config)
        .arg("--cache")
        .arg(app_data.join("npm-cache"))
        .arg(format!("{}@{version}", item.package))
        .current_dir(&root);
    // A user's npm settings must not change what ARMETIQ installs.
    for (key, _) in std::env::vars_os() {
        if key
            .to_string_lossy()
            .to_ascii_lowercase()
            .starts_with("npm_config_")
        {
            command.env_remove(key);
        }
    }
    run(&mut command, Duration::from_secs(600))
        .map_err(|error| format!("Could not install the {}: {error}", item.label))?;
    let manifest = staged.join(format!("node_modules/{}/package.json", item.package));
    let installed: serde_json::Value = fs::read(&manifest)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .ok_or_else(|| format!("The {} install is incomplete.", item.label))?;
    if installed["version"].as_str().map(stable) != Some(Ok(version.clone()))
        || !staged.join(entry_path(item)).is_file()
    {
        return Err(format!("The {} install is incomplete.", item.label));
    }
    publish(&staged, &dir.join(format!("{}-v{version}", item.id)))
        .map_err(|error| format!("Cannot finish installing the {}: {error}", item.label))
}

// Removes older versions that no running process uses. A folder in use can't be removed
// on Windows, so it stays until a later check.
pub fn prune(app_data: &Path) {
    let keep_newest = |dir: PathBuf, prefix: String| {
        let Ok(entries) = fs::read_dir(&dir) else {
            return;
        };
        let mut versions: Vec<(Version, PathBuf)> = entries
            .filter_map(Result::ok)
            .filter_map(|entry| {
                let version =
                    Version::parse(entry.file_name().to_str()?.strip_prefix(&prefix)?).ok()?;
                Some((version, entry.path()))
            })
            .collect();
        versions.sort_by(|(a, _), (b, _)| b.cmp_precedence(a));
        for (_, path) in versions.into_iter().skip(1) {
            let _ = fs::remove_dir_all(path);
        }
    };
    keep_newest(runtime_dir(app_data), "node-v".into());
    for item in AGENTS {
        keep_newest(agents_dir(app_data), format!("{}-v", item.id));
    }
}

pub(crate) fn run(command: &mut Command, timeout: Duration) -> Result<String, String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("could not start: {error}"))?;
    let read = |mut stream: Box<dyn Read + Send>| {
        std::thread::spawn(move || {
            let mut text = String::new();
            let _ = stream.read_to_string(&mut text);
            text
        })
    };
    let reader = read(Box::new(child.stdout.take().ok_or("no output")?));
    let errors = read(Box::new(child.stderr.take().ok_or("no output")?));
    let started = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|error| error.to_string())? {
            break status;
        }
        if started.elapsed() > timeout {
            let _ = child.kill();
            let _ = child.wait();
            return Err("it took too long".into());
        }
        std::thread::sleep(Duration::from_millis(200));
    };
    let output = reader.join().unwrap_or_default();
    let errors = errors.join().unwrap_or_default();
    if status.success() {
        return Ok(output);
    }
    // npm prints its reason on the first `npm error` line; the rest is log noise.
    let reason = errors
        .lines()
        .map(|line| line.trim_start_matches("npm error").trim())
        .find(|line| !line.is_empty() && !line.starts_with("A complete log"))
        .map(|line| line.chars().take(200).collect::<String>());
    Err(match reason {
        Some(reason) => reason,
        None => format!("it exited with code {}", status.code().unwrap_or(-1)),
    })
}
