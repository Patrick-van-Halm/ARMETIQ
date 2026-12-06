use std::path::Path;

use portable_pty::CommandBuilder;
use serde::Serialize;

#[derive(Serialize)]
pub struct Profile {
    id: String,
    label: String,
}

#[cfg(not(windows))]
pub(super) fn available() -> Vec<Profile> {
    vec![Profile {
        id: "default".into(),
        label: "Default Shell".into(),
    }]
}

#[cfg(not(windows))]
pub(super) fn command(id: &str, cwd: &Path) -> Result<CommandBuilder, String> {
    if id != "default" {
        return Err(unavailable());
    }
    let mut shell = CommandBuilder::new_default_prog();
    shell.cwd(cwd);
    #[cfg(unix)]
    shell.env("TERM", "xterm-256color");
    Ok(shell)
}

fn unavailable() -> String {
    "Choose an installed terminal shell.".into()
}

#[cfg(windows)]
pub(super) use windows::{available, command, drive_path};

#[cfg(windows)]
mod windows {
    use std::{
        env,
        path::{Component, PathBuf, Prefix},
    };

    use super::*;
    use crate::remote_folders::{distros, program};

    const NATIVE: [(&str, &str, &str); 3] = [
        ("default", "Command Prompt", "cmd.exe"),
        (
            "powershell",
            "Windows PowerShell",
            r"WindowsPowerShell\v1.0\powershell.exe",
        ),
        ("pwsh", "PowerShell 7", "pwsh.exe"),
    ];

    pub(in crate::terminal) fn drive_path(path: &Path) -> bool {
        path.is_absolute()
            && matches!(
                path.components().next(),
                Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::Disk(_))
            )
    }

    fn system_shell(exe: &str) -> Option<PathBuf> {
        let path = PathBuf::from(program(exe).ok()?.get_program());
        (drive_path(&path) && path.is_file()).then_some(path)
    }

    fn pwsh() -> Option<PathBuf> {
        let install = env::var_os("ProgramFiles").map(PathBuf::from);
        let path = env::var_os("PATH").unwrap_or_default();
        install
            .into_iter()
            .map(|dir| dir.join(r"PowerShell\7\pwsh.exe"))
            .chain(env::split_paths(&path).map(|dir| dir.join("pwsh.exe")))
            // Never resolve an executable against the application or workspace cwd.
            .find(|candidate| drive_path(candidate) && candidate.is_file())
    }

    fn native_shell(exe: &str) -> Option<PathBuf> {
        if exe == "pwsh.exe" {
            pwsh()
        } else {
            system_shell(exe)
        }
    }

    fn wsl_distros() -> impl Iterator<Item = String> {
        distros().into_iter().filter(|name| {
            !name.starts_with('-') && !name.contains('"') && !name.chars().any(char::is_control)
        })
    }

    pub(in crate::terminal) fn available() -> Vec<Profile> {
        let mut profiles: Vec<_> = NATIVE
            .iter()
            .filter(|(_, _, exe)| native_shell(exe).is_some())
            .map(|(id, label, _)| Profile {
                id: (*id).into(),
                label: (*label).into(),
            })
            .collect();
        if system_shell("wsl.exe").is_some() {
            profiles.extend(wsl_distros().map(|name| Profile {
                id: format!("wsl:{name}"),
                label: format!("WSL: {name}"),
            }));
        }
        profiles
    }

    pub(in crate::terminal) fn command(id: &str, cwd: &Path) -> Result<CommandBuilder, String> {
        let mut shell = if let Some(distro) = id.strip_prefix("wsl:") {
            let exe = system_shell("wsl.exe").ok_or_else(unavailable)?;
            if !wsl_distros().any(|name| name == distro) {
                return Err(unavailable());
            }
            let mut shell = CommandBuilder::new(exe);
            // WSL converts this Windows path using the selected distro's mount settings.
            shell.args(["--distribution", distro, "--cd"]);
            shell.arg(cwd);
            shell
        } else {
            let exe = NATIVE
                .iter()
                .find(|(profile, _, _)| *profile == id)
                .and_then(|(_, _, exe)| native_shell(exe))
                .ok_or_else(unavailable)?;
            CommandBuilder::new(exe)
        };
        shell.cwd(cwd);
        Ok(shell)
    }
}
