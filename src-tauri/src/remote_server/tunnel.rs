//! Serves a tunnel: runs the allowed Windows program and relays its stdio lines to the remote
//! program that opened the tunnel. Its stderr is discarded, as it can contain secrets.

use super::connection::{Event, Process, Writer};
use serde_json::{Value, json};
use std::{
    env,
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::mpsc::Receiver,
    thread,
};

pub(super) fn serve(
    channel: &str,
    process: Option<Process>,
    events: Receiver<Event>,
    writer: &Writer,
) {
    let close = |code: Value| {
        let _ = writer.frame(&json!({"c": channel, "x": code}));
    };
    let Some(mut child) = process.and_then(|process| command(&process)?.spawn().ok()) else {
        // Unknown or unstartable programs close the tunnel; the remote program sees its end.
        close(Value::Null);
        return;
    };
    let (Some(mut stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
        let _ = child.kill();
        close(Value::Null);
        return;
    };
    thread::spawn(move || {
        for event in events {
            let Event::Line(line) = event else { break };
            if writeln!(stdin, "{line}")
                .and_then(|()| stdin.flush())
                .is_err()
            {
                break;
            }
        }
    });
    for line in BufReader::new(stdout).lines() {
        let Ok(line) = line else { break };
        if writer.frame(&json!({"c": channel, "d": line})).is_err() {
            let _ = child.kill();
            break;
        }
    }
    let code = child.wait().ok().and_then(|status| status.code());
    close(code.map_or(Value::Null, Value::from));
}

fn command(process: &Process) -> Option<Command> {
    let mut command = Command::new(resolve(&process.command)?);
    command
        .args(&process.args)
        .envs(&process.env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    if let Some(cwd) = &process.cwd {
        command.current_dir(cwd);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    Some(command)
}

/// Finds a program the way a shell would, including `npx.cmd`-style scripts on Windows.
pub(super) fn resolve(name: &str) -> Option<PathBuf> {
    let path = Path::new(name);
    let extensions: Vec<String> = if cfg!(windows) && path.extension().is_none() {
        env::var("PATHEXT")
            .unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".into())
            .split(';')
            .filter(|ext| !ext.is_empty())
            .map(str::to_owned)
            .collect()
    } else {
        vec![String::new()]
    };
    let candidates = |dir: &Path| {
        extensions
            .iter()
            .map(|ext| dir.join(format!("{name}{ext}")))
            .collect::<Vec<_>>()
    };
    if path.components().count() > 1 || path.is_absolute() {
        let dir = path.parent().unwrap_or(Path::new(""));
        let file = path.file_name()?.to_str()?;
        return extensions
            .iter()
            .map(|ext| dir.join(format!("{file}{ext}")))
            .find(|candidate| candidate.is_file());
    }
    env::split_paths(&env::var_os("PATH")?)
        .flat_map(|dir| candidates(&dir))
        .find(|candidate| candidate.is_file())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[cfg(windows)]
    fn resolves_programs_on_path_and_by_location() {
        let found = resolve("cmd").expect("cmd is on PATH");
        assert!(found.is_file());
        assert!(resolve(found.to_str().unwrap()).is_some());
        assert!(resolve("armetiq-no-such-program").is_none());
    }
}
