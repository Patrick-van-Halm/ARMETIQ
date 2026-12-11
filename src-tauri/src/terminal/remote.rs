//! Terminals and tasks for WSL and SSH folders run on that machine: WSL through `wsl.exe --cd`
//! and SSH through `ssh -tt` with the folder's saved connection.

use std::path::Path;

use portable_pty::CommandBuilder;

use super::task::Task;
use crate::remote_folders::{program, quote};
use crate::remote_server::{
    ssh_location, ssh_read_file, ssh_terminal, ssh_workspace::quote_login_shell, wsl_location,
};

/// The program a task runs, as an argument list; `None` opens the user's shell.
fn task_argv(task: Option<&Task>, folder: &str) -> Option<Vec<String>> {
    match task? {
        Task::Script { name } => Some(["npm", "run", "--", name].map(str::to_owned).into()),
        Task::Command { executable, args } => Some(
            std::iter::once(executable)
                .chain(args)
                .map(|arg| arg.replace("{CWD}", folder))
                .collect(),
        ),
    }
}

fn shell_exec(argv: &[String]) -> String {
    let args = argv
        .iter()
        .map(|arg| quote_login_shell(arg))
        .collect::<Vec<_>>();
    format!("exec {}", args.join(" "))
}

/// The terminal command for a WSL or SSH folder, or `None` for a local folder.
pub(super) fn command(cwd: &str, task: Option<&Task>) -> Result<Option<CommandBuilder>, String> {
    let root = Path::new(cwd);
    let mut command = if let Some((distro, path)) = wsl_location(root) {
        let mut wsl = CommandBuilder::new(program("wsl.exe")?.get_program());
        wsl.args(["--distribution", &distro, "--cd", &path]);
        if let Some(argv) = task_argv(task, &path) {
            // WSL's direct exec skips shell setup, including nvm's PATH changes.
            wsl.args([
                "--exec",
                "sh",
                "-c",
                "exec \"${SHELL:-/bin/sh}\" -lic \"$1\"",
                "armetiq",
                &shell_exec(&argv),
            ]);
        }
        wsl
    } else if let Some((_, path)) = ssh_location(root) {
        // Tasks run in the user's shell setup too, so tools from nvm, conda and the like are found.
        let line = match task_argv(task, &path) {
            Some(argv) => format!(
                "exec \"${{SHELL:-/bin/sh}}\" -lic {}",
                quote(&shell_exec(&argv))
            ),
            None => "exec \"${SHELL:-/bin/sh}\" -l".into(),
        };
        ssh_terminal(root, &line)?
    } else {
        return Ok(None);
    };
    command.env("TERM", "xterm-256color");
    if let Some(home) = std::env::home_dir() {
        command.cwd(home);
    }
    Ok(Some(command))
}

/// `package.json` of a WSL or SSH folder: `None` for a local folder, `Some(None)` if missing.
pub(super) fn package_json(cwd: &str) -> Option<Result<Option<String>, String>> {
    let root = Path::new(cwd);
    if ssh_location(root).is_some() {
        return Some(
            ssh_read_file(root, "package.json", 1024 * 1024).and_then(|file| {
                file.map(|(bytes, _)| {
                    String::from_utf8(bytes).map_err(|_| "package.json is not UTF-8.".to_owned())
                })
                .transpose()
            }),
        );
    }
    wsl_location(root)?;
    Some(match std::fs::read_to_string(root.join("package.json")) {
        Ok(source) => Ok(Some(source)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("Could not read package.json: {error}")),
    })
}
