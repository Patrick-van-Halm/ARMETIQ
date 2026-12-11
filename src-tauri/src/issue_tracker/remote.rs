//! App-managed `gh` and `glab` for WSL and SSH sessions. They install next to the ARMETIQ
//! server (`~/.armetiq-server/tools`) and reuse the Windows sign-in: the token is passed to
//! each remote session's environment and never saved on the remote machine.

use std::{collections::BTreeMap, path::Path};

use crate::stack_target::Target;

/// Engine settings that only make sense on Windows; remote sessions get their own.
pub(crate) const LOCAL_ONLY_ENV: [&str; 4] =
    ["PATH", "GH_CONFIG_DIR", "GLAB_CONFIG_DIR", "GITLAB_TOKEN"];

/// Environment for a remote session. Starts any missing install in the background, so the
/// first session doesn't wait for the download; the CLI appears on PATH once it finishes.
#[cfg(windows)]
pub(crate) fn session_env(
    app_data: &Path,
    target: &Target,
    home: &str,
    remote_path: impl FnOnce() -> Result<String, String>,
) -> BTreeMap<String, String> {
    use super::cli::{TOOLS, Tool, installed_version, token};
    use std::time::Duration;

    let signed_in: Vec<_> = std::thread::scope(|scope| {
        let lookups: Vec<_> = TOOLS
            .map(|tool| {
                scope.spawn(move || Some((tool, token(app_data, tool, Duration::from_secs(8))?)))
            })
            .into();
        lookups
            .into_iter()
            .filter_map(|lookup| lookup.join().ok().flatten())
            .collect()
    });
    let mut env = BTreeMap::new();
    if signed_in.is_empty() {
        return env;
    }
    for (tool, token) in signed_in {
        if let Some(version) = installed_version(app_data, tool) {
            install_in_background(app_data, target, tool, version);
        }
        let name = match tool {
            Tool::Gh => "GH_TOKEN",
            Tool::Glab => "GITLAB_TOKEN",
        };
        env.insert(name.into(), token);
    }
    for (name, value) in [
        ("GH_PROMPT_DISABLED", "1"),
        ("GH_NO_UPDATE_NOTIFIER", "1"),
        ("GH_NO_EXTENSION_UPDATE_NOTIFIER", "1"),
        ("GLAB_CHECK_UPDATE", "false"),
    ] {
        env.insert(name.into(), value.into());
    }
    // The server merges this over its own environment, so keep the remote PATH after ours.
    if let Ok(path) = remote_path() {
        env.insert(
            "PATH".into(),
            format!(
                "{}/.armetiq-server/tools/bin:{path}",
                home.trim_end_matches('/')
            ),
        );
    }
    env
}

#[cfg(not(windows))]
pub(crate) fn session_env(
    _: &Path,
    _: &Target,
    _: &str,
    _: impl FnOnce() -> Result<String, String>,
) -> BTreeMap<String, String> {
    BTreeMap::new()
}

/// Installs the CLI release matching Windows, or exits 30 with the machine type when the
/// checksum is still needed. `tools/bin` links to the current version.
#[cfg(windows)]
const INSTALL: &str = r#"
set -eu
umask 022
name=$1 version=$2 url=$3 sum=$4 inner=$5
root="$HOME/.armetiq-server/tools"
dest="$root/$name-v$version"
ready() { [ ! -L "$1" ] && [ -f "$1/$name" ] && [ -x "$1/$name" ]; }
link() {
    mkdir -p "$root/bin"
    ln -sfn "$dest/$name" "$root/bin/$name"
    for old in "$root/$name"-v*; do
        [ "$old" = "$dest" ] || rm -rf -- "$old"
    done
}
if ready "$dest"; then link; exit 0; fi
if [ -z "$sum" ]; then uname -m; exit 30; fi
mkdir -p "$root"
stage=$(mktemp -d "$root/.stage.XXXXXX")
trap 'rm -rf "$stage"' EXIT
if command -v curl >/dev/null 2>&1; then
    curl -fsSL --proto '=https' --proto-redir '=https' --max-filesize 134217728 -o "$stage/cli.tgz" "$url" || exit 20
elif command -v wget >/dev/null 2>&1; then
    wget -q --https-only -O "$stage/cli.tgz" "$url" || exit 20
else
    exit 21
fi
if command -v sha256sum >/dev/null 2>&1; then actual=$(sha256sum "$stage/cli.tgz")
elif command -v shasum >/dev/null 2>&1; then actual=$(shasum -a 256 "$stage/cli.tgz")
else exit 23; fi
[ "${actual%% *}" = "$sum" ] || exit 22
mkdir "$stage/x" "$stage/out"
tar -xzf "$stage/cli.tgz" -C "$stage/x" --no-same-owner --no-same-permissions "$inner" || exit 24
mv -- "$stage/x/$inner" "$stage/out/$name"
chmod 755 "$stage/out/$name"
"$stage/out/$name" --version >/dev/null 2>&1 || exit 24
if ! ready "$dest"; then
    rm -rf -- "$dest"
    mv -T -- "$stage/out" "$dest"
fi
link
"#;

#[cfg(windows)]
fn install_in_background(
    app_data: &Path,
    target: &Target,
    tool: super::cli::Tool,
    version: semver::Version,
) {
    use std::{collections::HashSet, sync::Mutex};
    static RUNNING: Mutex<Option<HashSet<String>>> = Mutex::new(None);

    let Ok(key) = serde_json::to_string(&(target, tool.name())) else {
        return;
    };
    let Ok(mut running) = RUNNING.lock() else {
        return;
    };
    if !running.get_or_insert_default().insert(key.clone()) {
        return;
    }
    drop(running);
    let (app_data, target) = (app_data.to_path_buf(), target.clone());
    std::thread::spawn(move || {
        if let Err(error) = install(&app_data, &target, tool, &version) {
            eprintln!(
                "Could not install {} on the remote machine: {error}",
                tool.name()
            );
        }
        if let Ok(mut running) = RUNNING.lock()
            && let Some(running) = running.as_mut()
        {
            running.remove(&key);
        }
    });
}

#[cfg(windows)]
fn install(
    app_data: &Path,
    target: &Target,
    tool: super::cli::Tool,
    version: &semver::Version,
) -> Result<(), String> {
    use std::time::Duration;

    let runner = crate::stack_target::Runner {
        target,
        trust_dir: &app_data.join("ssh"),
    };
    let version = version.to_string();
    let run = |url: &str, sum: &str, inner: &str| {
        runner.run_with_timeout(
            &[
                "sh",
                "-c",
                INSTALL,
                "armetiq",
                tool.name(),
                &version,
                url,
                sum,
                inner,
            ],
            Duration::from_secs(10 * 60),
        )
    };
    let output = run("", "", "")?;
    let output = match output.status.code() {
        Some(30) => {
            let machine = String::from_utf8_lossy(&output.stdout);
            let archive = super::cli::download::linux_archive(
                tool,
                &semver::Version::parse(&version).map_err(|_| "Invalid version.")?,
                machine.trim(),
            )?;
            run(&archive.url, &archive.sha256, &archive.inner)?
        }
        _ => output,
    };
    match output.status.code() {
        Some(0) => Ok(()),
        Some(20) => Err("the download failed".into()),
        Some(21) => Err("curl or wget is missing".into()),
        Some(22) => Err("the download failed verification".into()),
        Some(23) => Err("sha256sum is missing".into()),
        Some(24) => Err("the download couldn't be unpacked or started".into()),
        _ => Err("the install script failed".into()),
    }
}
