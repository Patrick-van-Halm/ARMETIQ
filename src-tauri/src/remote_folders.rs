use serde::{Deserialize, Serialize};
use std::{
    io::Read,
    path::{Path, PathBuf},
    process::{Command, ExitStatus, Output, Stdio},
    thread,
    time::{Duration, Instant},
};

mod askpass;
mod credentials;
pub(crate) mod host_key;
mod key_copy;
mod password;
pub(crate) mod requests;

pub(crate) use askpass::answer as answer_askpass;

/// How `ssh.exe` signs in: with a key file (or the agent), or with the saved password.
enum SignIn<'a> {
    Key(Option<&'a Path>),
    SavedPassword,
}
mod trust;

pub(crate) const TARGET_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_OUTPUT: usize = 1024 * 1024;
const LIST: &str = r#"set -eu; cd -P -- "${1:-$HOME}"
if [ -n "${2:-}" ]; then
    mkdir -- "$2"
    cd -P -- "./$2"
fi
printf '%s\0' "$PWD"
find -L . -mindepth 1 -maxdepth 1 -type d -printf '%f\0'"#;
const CREATE_ERROR: &str = "Could not create the remote folder. Check that the name is available and you can write to the parent folder.";

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Remote {
    Wsl {
        distro: String,
    },
    Ssh {
        host: String,
        port: u16,
        user: String,
        key: Option<PathBuf>,
        password: Option<String>,
        #[serde(default)]
        stored_password: bool,
        remember_password: Option<bool>,
    },
}

#[derive(Serialize)]
pub struct Folders {
    path: String,
    directories: Vec<String>,
}

pub(crate) fn program(name: &str) -> Result<Command, String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let root =
            std::env::var_os("SystemRoot").ok_or("Windows system directory is unavailable.")?;
        let path = PathBuf::from(root).join("System32").join(name);
        let mut command = Command::new(path);
        command.creation_flags(0x08000000);
        Ok(command)
    }
    #[cfg(not(windows))]
    Ok(Command::new(name))
}

/// WSL resets Windows' HOME even when it is listed in WSLENV. Set an explicitly requested
/// Linux home after --exec so checkout operations, Pi setup and the server agree.
pub(crate) fn wsl_command(distro: &str) -> Result<Command, String> {
    let mut command = program("wsl.exe")?;
    command.args(["--distribution", distro, "--exec"]);
    if let Some(home) = std::env::var_os("ARMETIQ_WSL_HOME") {
        let home = home
            .to_str()
            .filter(|home| {
                home.starts_with('/')
                    && !home.trim_matches('/').is_empty()
                    && !home.split('/').any(|part| matches!(part, "." | ".."))
                    && !home.chars().any(char::is_control)
            })
            .ok_or("ARMETIQ_WSL_HOME must be an absolute Linux directory path.")?;
        command.args(["env", &format!("HOME={home}")]);
    }
    Ok(command)
}

pub(crate) fn command_output(mut command: Command, timeout: Duration) -> Result<Output, String> {
    use crate::remote_server::connecting::check_cancelled;
    check_cancelled()?;
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("Could not start the target process ({error})."))?;
    fn capture(pipe: impl Read + Send + 'static) -> thread::JoinHandle<std::io::Result<Vec<u8>>> {
        thread::spawn(move || {
            let mut bytes = Vec::new();
            pipe.take(MAX_OUTPUT as u64 + 1).read_to_end(&mut bytes)?;
            Ok(bytes)
        })
    }
    let stdout = capture(child.stdout.take().expect("stdout is piped"));
    let stderr = capture(child.stderr.take().expect("stderr is piped"));
    let deadline = Instant::now() + timeout;
    let status = loop {
        if let Err(error) = check_cancelled() {
            let _ = child.kill();
            let _ = child.wait();
            return Err(error);
        }
        match child.try_wait() {
            Ok(Some(status)) if stdout.is_finished() && stderr.is_finished() => break status,
            Ok(_) if Instant::now() < deadline => thread::sleep(Duration::from_millis(20)),
            other => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(match other {
                    Err(_) => "Could not wait for the target process. Its outcome is unknown.",
                    _ => "The target request timed out. Its outcome is unknown.",
                }
                .into());
            }
        }
    };
    fn collect(reader: thread::JoinHandle<std::io::Result<Vec<u8>>>) -> Result<Vec<u8>, String> {
        let bytes = reader
            .join()
            .ok()
            .and_then(Result::ok)
            .ok_or("Could not read target output. The outcome is unknown.")?;
        if bytes.len() > MAX_OUTPUT {
            return Err("Target output exceeded the limit. The outcome is unknown.".into());
        }
        Ok(bytes)
    }
    Ok(Output {
        status,
        stdout: collect(stdout)?,
        stderr: collect(stderr)?,
    })
}

pub(crate) fn posix_exit_status(code: u8) -> ExitStatus {
    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt;
        ExitStatus::from_raw(i32::from(code) << 8)
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::ExitStatusExt;
        ExitStatus::from_raw(u32::from(code))
    }
}

fn output(command: Command, failure: &str) -> Result<Vec<u8>, String> {
    let result = command_output(command, Duration::from_secs(12))?;
    if !result.status.success() {
        let detail = String::from_utf8_lossy(&result.stderr).to_ascii_lowercase();
        let hint = if detail.contains("host key verification failed")
            || detail.contains("remote host identification has changed")
        {
            "The SSH host key could not be verified. Confirm the fingerprint with your server administrator before changing known hosts."
        } else if detail.contains("could not resolve hostname") {
            "SSH could not resolve the host name. Check the address and your network."
        } else if detail.contains("connection refused") {
            "The remote machine refused the connection. Check the SSH port and service."
        } else if detail.contains("permission denied (") {
            "SSH sign-in was denied. Check the account and its authorized key."
        } else if detail.contains("connection timed out") {
            "SSH could not reach the host before the connection timed out."
        } else {
            failure
        };
        return Err(hint.into());
    }
    Ok(result.stdout)
}

#[tauri::command]
pub async fn wsl_distributions() -> Result<Vec<String>, String> {
    crate::run_blocking(|| Ok(distros())).await
}

#[tauri::command]
pub async fn browse_remote_folders(
    app: tauri::AppHandle,
    target: Remote,
    path: String,
    request_id: Option<String>,
) -> Result<Folders, String> {
    let trust_dir = crate::app_data(&app)?.join("ssh");
    let request = requests::Request::start(request_id)?;
    crate::run_blocking(move || match request {
        Some(request) => request.run(|| list(target, path, "", &trust_dir)),
        None => list(target, path, "", &trust_dir),
    })
    .await
}

#[tauri::command]
pub async fn create_remote_folder(
    app: tauri::AppHandle,
    target: Remote,
    path: String,
    name: String,
) -> Result<Folders, String> {
    let name = name.trim().to_owned();
    if name.is_empty() || matches!(name.as_str(), "." | "..") || name.contains(['/', '\\', '\0']) {
        return Err("Enter a folder name without slashes.".into());
    }
    if path.is_empty() {
        return Err("Choose a parent folder first.".into());
    }
    let trust_dir = crate::app_data(&app)?.join("ssh");
    crate::run_blocking(move || list(target, path, &name, &trust_dir)).await
}

pub fn distros() -> Vec<String> {
    list_distros(false)
}

pub(crate) fn running_distros() -> Vec<String> {
    list_distros(true)
}

fn list_distros(running_only: bool) -> Vec<String> {
    if !cfg!(windows) {
        return Vec::new();
    }
    let Ok(mut command) = program("wsl.exe") else {
        return Vec::new();
    };
    command.args(["--list", "--quiet"]);
    if running_only {
        command.arg("--running");
    }
    let Ok(bytes) = output(command, "Could not detect WSL distributions.") else {
        return Vec::new();
    };
    let text = if bytes.starts_with(&[0xff, 0xfe]) || bytes.get(1) == Some(&0) {
        String::from_utf16_lossy(
            &bytes
                .as_chunks::<2>()
                .0
                .iter()
                .copied()
                .map(u16::from_le_bytes)
                .collect::<Vec<_>>(),
        )
    } else {
        String::from_utf8_lossy(&bytes).into_owned()
    };
    text.trim_start_matches('\u{feff}')
        .lines()
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(str::to_owned)
        .collect()
}

pub(crate) fn quote(arg: &str) -> String {
    format!("'{}'", arg.replace('\'', "'\\''"))
}

fn list(remote: Remote, path: String, name: &str, trust_dir: &Path) -> Result<Folders, String> {
    if path.len() > 4096 || path.contains('\0') || (!path.is_empty() && !path.starts_with('/')) {
        return Err("Enter an absolute remote path, such as /home/user.".into());
    }
    let (command, failure) = match remote {
        Remote::Wsl { distro } => {
            if !distros().contains(&distro) {
                return Err("Choose an installed WSL distribution.".into());
            }
            let mut command = wsl_command(&distro)?;
            command.args(["sh", "-c", LIST, "armetiq", &path, name]);
            (
                command,
                if name.is_empty() {
                    "Could not list this WSL folder. Check the path and permissions."
                } else {
                    CREATE_ERROR
                },
            )
        }
        Remote::Ssh {
            host,
            port,
            user,
            key,
            password,
            stored_password,
            remember_password,
        } => {
            validate_ssh(&host, port, &user)?;
            let trust = trust::Trust::open(trust_dir, false)?;
            let remote_command = format!(
                "sh -c {} armetiq {} {}",
                quote(LIST),
                quote(&path),
                quote(name)
            );
            if password.is_some() || stored_password {
                if key.is_some() || (stored_password && password.is_some()) {
                    return Err("Choose one SSH sign-in method.".into());
                }
                let account = ssh_account(&host, port, &user);
                let password = match password {
                    Some(password) => password,
                    None => credentials::load(&account)?,
                };
                validate_password(&password)?;
                let folders = parse_folders(password::list(
                    &host,
                    port,
                    &user,
                    &password,
                    &remote_command,
                    trust,
                    if name.is_empty() {
                        "Could not list this SSH folder. Check the path and permissions."
                    } else {
                        CREATE_ERROR
                    },
                )?)?;
                if let Some(remember) = remember_password {
                    crate::remote_server::connecting::check_cancelled()?;
                    credentials::update(&account, remember.then_some(password.as_str()))?;
                }
                return Ok(folders);
            }
            let _lock = trust.lock()?;
            let command = ssh_command(
                &host,
                port,
                &user,
                SignIn::Key(key.as_deref()),
                &remote_command,
                &trust,
            )?;
            return parse_folders(output(
                command,
                if name.is_empty() {
                    "Could not open this SSH folder. Check the path, authentication, and whether the server’s host key has changed."
                } else {
                    CREATE_ERROR
                },
            )?);
        }
    };
    parse_folders(output(command, failure)?)
}

fn validate_ssh(host: &str, port: u16, user: &str) -> Result<(), String> {
    if host.is_empty()
        || host.len() > 253
        || host.starts_with('-')
        || !host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-:".contains(&b))
        || user.is_empty()
        || user.len() > 64
        || user.starts_with('-')
        || !user
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        || port == 0
    {
        return Err("Enter a valid SSH host, user, and port.".into());
    }
    Ok(())
}

fn ssh_account(host: &str, port: u16, user: &str) -> String {
    format!("{user}@[{}]:{port}", host.to_ascii_lowercase())
}

fn validate_password(password: &str) -> Result<(), String> {
    if password.is_empty() || password.len() > 1024 || password.contains('\0') {
        return Err("Enter an SSH password without a key file (up to 1024 bytes).".into());
    }
    Ok(())
}

fn ssh_command(
    host: &str,
    port: u16,
    user: &str,
    sign_in: SignIn<'_>,
    remote_command: &str,
    trust: &trust::Trust,
) -> Result<Command, String> {
    let password = matches!(sign_in, SignIn::SavedPassword);
    let mut command = program(if cfg!(windows) {
        "OpenSSH/ssh.exe"
    } else {
        "ssh"
    })?;
    command.args([
        "-F",
        "none",
        "-T",
        "-a",
        "-x",
        "-o",
        // Batch mode turns off password prompts, including the askpass answer.
        if password {
            "BatchMode=no"
        } else {
            "BatchMode=yes"
        },
        "-o",
        "StrictHostKeyChecking=yes",
        "-o",
        &trust.openssh_option()?,
        "-o",
        "UpdateHostKeys=no",
        "-o",
        "ClearAllForwardings=yes",
        "-o",
        "ConnectTimeout=5",
        "-o",
        if password {
            "PreferredAuthentications=password,keyboard-interactive"
        } else {
            "PreferredAuthentications=publickey"
        },
        "-o",
        "NumberOfPasswordPrompts=1",
        "-p",
        &port.to_string(),
        "-l",
        user,
    ]);
    match sign_in {
        SignIn::Key(Some(key)) => {
            if !key.is_absolute() || !key.is_file() {
                return Err("Choose a local SSH private key file.".into());
            }
            let key = key_copy::usable_key(key, trust.dir())?;
            command.args(["-o", "IdentitiesOnly=yes", "-i"]).arg(key);
        }
        SignIn::Key(None) => {}
        SignIn::SavedPassword => {
            let account = ssh_account(host, port, user);
            // Fail early with a clear message instead of a rejected sign-in.
            validate_password(&credentials::load(&account)?)?;
            askpass::configure(&mut command, &account)?;
        }
    }
    command.arg("--").arg(host).arg(remote_command);
    Ok(command)
}

/// Builds a long-lived SSH process for the ARMETIQ server. The returned host-key lock must be
/// held until the server answers.
pub(crate) fn ssh_stream(
    host: &str,
    port: u16,
    user: &str,
    key: Option<&Path>,
    stored_password: bool,
    remote_command: &str,
    trust_dir: &Path,
) -> Result<(Command, std::fs::File), String> {
    validate_ssh(host, port, user)?;
    let sign_in = match (stored_password, key) {
        (false, key) => SignIn::Key(key),
        (true, None) => SignIn::SavedPassword,
        (true, Some(_)) => return Err("Choose one SSH sign-in method.".into()),
    };
    let trust = trust::Trust::open(trust_dir, false)?;
    let lock = trust.lock()?;
    let command = ssh_command(host, port, user, sign_in, remote_command, &trust)?;
    Ok((command, lock))
}

#[expect(
    clippy::too_many_arguments,
    reason = "One SSH target's connection fields plus the command and its limit."
)]
pub(crate) fn run_ssh(
    host: &str,
    port: u16,
    user: &str,
    key: Option<&Path>,
    stored_password: bool,
    remote_command: &str,
    trust_dir: &Path,
    timeout: Duration,
) -> Result<Output, String> {
    validate_ssh(host, port, user)?;
    let trust = trust::Trust::open(trust_dir, false)?;
    if stored_password {
        if key.is_some() {
            return Err("Choose one SSH sign-in method.".into());
        }
        let password = credentials::load(&ssh_account(host, port, user))?;
        validate_password(&password)?;
        return password::run(host, port, user, &password, remote_command, trust, timeout);
    }
    let _lock = trust.lock()?;
    let command = ssh_command(host, port, user, SignIn::Key(key), remote_command, &trust)?;
    command_output(command, timeout)
}

fn parse_folders(bytes: Vec<u8>) -> Result<Folders, String> {
    let text = String::from_utf8(bytes).map_err(|_| "The remote folder list is not UTF-8.")?;
    let mut fields = text.split_terminator('\0');
    let path = fields
        .next()
        .filter(|p| p.starts_with('/'))
        .ok_or("The remote target returned an invalid folder listing.")?
        .to_owned();
    let mut directories: Vec<_> = fields
        .filter(|name| !name.is_empty() && *name != "." && *name != ".." && !name.contains('/'))
        .map(str::to_owned)
        .collect();
    directories.sort_unstable();
    Ok(Folders { path, directories })
}
