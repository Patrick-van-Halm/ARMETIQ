//! ARMETIQ server bundle: installs the Pi engine on a WSL or SSH target, pinned to the
//! version this ARMETIQ install runs. The Linux Pi binary is also a Bun runtime
//! (`BUN_BE_BUN=1`), so the bundle needs no Node.js on the remote machine.

use crate::{
    installer,
    stack_target::{Runner, Target},
};
use serde::Serialize;

pub mod connecting;
mod connection;
pub(crate) mod dropped_mentions;
mod engine;
mod mcp;
mod relay;
pub(crate) mod ssh_workspace;
pub(crate) mod ssh_worktrees;
mod tunnel;

pub(crate) use engine::spawn_remote;
pub use engine::{EngineChild, EngineStdin, spawn_engine, wsl_location};
pub use mcp::{RUNS_ON as MCP_RUNS_ON, RemoteMcp, SERVERS_ENV as MCP_SERVERS_ENV};
pub(crate) use relay::sync_context_limits;
pub use relay::sync_session_file;
pub use ssh_workspace::{
    git as ssh_git, init, list_dir as ssh_list_dir, member_root as ssh_member_root,
    read_file as ssh_read_file, resolve as resolve_ssh, ssh_location, ssh_terminal,
};

/// Whether a workspace path is in WSL or on an SSH machine.
pub fn is_remote(path: &Path) -> bool {
    wsl_location(path).is_some() || ssh_location(path).is_some()
}
use std::{path::Path, time::Duration};

const INSTALL_TIMEOUT: Duration = Duration::from_secs(15 * 60);

// Verified install moved into place whole; `prune` (best effort) drops versions no process runs.
const INSTALL: &str = r#"
set -eu
umask 022
version=$1 url=$2 sum=$3 size=$4
case $(uname -s) in Linux) ;; *) exit 25 ;; esac
root="$HOME/.armetiq-server"
dest="$root/pi-v$version"
ready() { [ ! -L "$1" ] && [ -f "$1/pi" ] && [ -x "$1/pi" ] && [ "$("$1/pi" --version 2>/dev/null)" = "$version" ]; }
prune() {
    in_use=
    for link in /proc/[0-9]*/exe; do
        exe=$(readlink "$link" 2>/dev/null) || continue
        case $exe in "$root"/pi-v*/*) in_use="$in_use ${exe#"$root"/}" ;; esac
    done
    for old in "$root"/pi-v*; do
        [ -d "$old" ] && [ ! -L "$old" ] && [ "$old" != "$dest" ] || continue
        case "$in_use " in *" ${old##*/}/"*) continue ;; esac
        rm -rf -- "$old"
    done
    find "$root" -maxdepth 1 -name '.stage.*' -mmin +1440 -exec rm -rf -- {} + 2>/dev/null
}
if ready "$dest"; then prune || :; printf '%s\n' "$dest/pi"; exit 0; fi
if [ -z "$url" ]; then uname -m; exit 30; fi
mkdir -p "$root"
stage=$(mktemp -d "$root/.stage.XXXXXX")
trap 'rm -rf "$stage"' EXIT
if command -v curl >/dev/null 2>&1; then
    curl -fsSL --proto '=https' --proto-redir '=https' --max-filesize "$size" -o "$stage/pi.tgz" "$url" || exit 20
elif command -v wget >/dev/null 2>&1; then
    wget -q --https-only -O "$stage/pi.tgz" "$url" || exit 20
else
    exit 21
fi
[ $(wc -c < "$stage/pi.tgz") -eq "$size" ] || exit 22
if command -v sha256sum >/dev/null 2>&1; then actual=$(sha256sum "$stage/pi.tgz")
elif command -v shasum >/dev/null 2>&1; then actual=$(shasum -a 256 "$stage/pi.tgz")
else exit 23; fi
[ "${actual%% *}" = "$sum" ] || exit 22
tar -xzf "$stage/pi.tgz" -C "$stage" --no-same-owner --no-same-permissions || exit 24
ready "$stage/pi" || exit 24
if ! ready "$dest"; then
    rm -rf -- "$dest"
    mv -T -- "$stage/pi" "$dest"
fi
prune || :
printf '%s\n' "$dest/pi"
"#;

#[derive(Serialize)]
pub struct Prepared {
    version: String,
    executable: String,
}

#[tauri::command]
pub async fn prepare_remote_server(
    app: tauri::AppHandle,
    target: Target,
) -> Result<Prepared, String> {
    let data = crate::app_data(&app)?;
    crate::run_blocking(move || {
        let prepared = prepare(&data, &target)?;
        connection::Connection::open(&prepared, &target, &data.join("ssh"))?
            .check_engine(&prepared.version)?;
        Ok(prepared)
    })
    .await
}

fn prepare(app_data: &Path, target: &Target) -> Result<Prepared, String> {
    if let Target::Wsl { distro } = target
        && !crate::remote_folders::distros().contains(distro)
    {
        return Err("Choose an installed WSL distribution.".into());
    }
    if matches!(target, Target::Local) {
        return Err("Choose a WSL or SSH target for the ARMETIQ server.".into());
    }
    let installed_version = installer::installed_version(app_data)?
        .ok_or("Install the Pi engine in ARMETIQ before connecting to a remote machine.")?;
    let runner = Runner {
        target,
        trust_dir: &app_data.join("ssh"),
    };
    let version = installed_version.to_string();
    let run = |url: &str, sum: &str, size: &str| {
        runner.run_with_timeout(
            &["sh", "-c", INSTALL, "armetiq", &version, url, sum, size],
            INSTALL_TIMEOUT,
        )
    };
    let output = run("", "", "")?;
    let output = if output.status.code() == Some(30) {
        let machine = String::from_utf8_lossy(&output.stdout);
        connecting::check_cancelled()?;
        connecting::step("Installing the Pi engine on the remote machine…");
        let archive = installer::linux_archive(app_data, &installed_version, machine.trim())?;
        run(&archive.url, &archive.sha256, &archive.size.to_string())?
    } else {
        output
    };
    let failure = match output.status.code() {
        Some(0) => None,
        Some(20) => Some(
            "The remote machine couldn't download the Pi engine. Check its internet access to github.com.",
        ),
        Some(21) => Some("Install curl or wget on the remote machine, then try again."),
        Some(22) => {
            Some("The Pi engine download on the remote machine failed verification. Try again.")
        }
        Some(23) => Some("Install sha256sum (coreutils) on the remote machine, then try again."),
        Some(24) => Some("The Pi engine couldn't be unpacked or started on the remote machine."),
        Some(25) => Some("The ARMETIQ server needs a Linux remote machine."),
        _ => Some(
            "Could not install the Pi engine on the remote machine. Check free disk space and permissions in your home folder.",
        ),
    };
    if let Some(failure) = failure {
        return Err(failure.into());
    }
    let executable = String::from_utf8_lossy(&output.stdout)
        .lines()
        .last()
        .filter(|path| path.starts_with('/') && path.ends_with(&format!("/pi-v{version}/pi")))
        .ok_or("The remote machine reported an unexpected Pi engine location.")?
        .to_owned();
    Ok(Prepared {
        version,
        executable,
    })
}
