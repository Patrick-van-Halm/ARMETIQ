use crate::{
    remote_folders::{
        TARGET_TIMEOUT, command_output, posix_exit_status, quote, run_ssh, wsl_command,
    },
    stack_git::GitTarget,
};
use serde::{Deserialize, Serialize};
use std::{
    env, fs,
    io::ErrorKind,
    path::{Path, PathBuf},
    process::{Command, Output},
    time::Duration,
};

#[derive(Clone, Debug, Serialize, Deserialize, Eq, PartialEq)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub enum Target {
    Local,
    Wsl {
        distro: String,
    },
    Ssh {
        host: String,
        port: u16,
        user: String,
        key: Option<PathBuf>,
        stored_password: bool,
    },
}

pub struct Runner<'a> {
    pub target: &'a Target,
    pub trust_dir: &'a Path,
}

const EXIT_MARKER: &[u8] = b"\nARMETIQ_EXIT=";

// The launcher can fail with the same code as a successful launch of a failing command.
const REMOTE_RUN: &str = r#"
if [ -n "$1" ]; then cd -P -- "$1" || exit 125; fi
shift
if [ "$1" = git ]; then
    names=$(awk 'BEGIN { for (name in ENVIRON) if (name ~ /^GIT_[A-Za-z0-9_]*$/) print name }') || exit 125
    for name in $names; do unset "$name" || exit 125; done
    export LC_ALL=C
fi
shift
(exec "$@")
status=$?
printf '\nARMETIQ_EXIT=%d\n' "$status" >&2
"#;

// `test -e` hides permission errors. GNU stat reports them separately and does not follow links.
const PATH_PROBE: &str = r#"
if error=$(LC_ALL=C stat -c '' -- "$1" 2>&1 >/dev/null); then exit 0; fi
case "$error" in
    'stat: cannot stat '*': No such file or directory'|'stat: cannot statx '*': No such file or directory') exit 1 ;;
    *) exit 2 ;;
esac
"#;

impl Runner<'_> {
    pub fn run(&self, cwd: Option<&str>, args: &[&str]) -> Result<Output, String> {
        self.run_inner(cwd, args, false, TARGET_TIMEOUT)
    }

    // Installs can outlast the usual remote command limit.
    pub fn run_with_timeout(&self, args: &[&str], timeout: Duration) -> Result<Output, String> {
        self.run_inner(None, args, false, timeout)
    }

    pub(crate) fn run_at_with_timeout(
        &self,
        cwd: &str,
        args: &[&str],
        timeout: Duration,
    ) -> Result<Output, String> {
        self.run_inner(Some(cwd), args, false, timeout)
    }

    // Resolve the checkout path and Git identity after the same physical chdir.
    pub fn remote_git_with_pwd(&self, cwd: &str, args: &[&str]) -> Result<Output, String> {
        let argv: Vec<_> = ["sh", "-c", "pwd -P && exec git \"$@\"", "armetiq"]
            .into_iter()
            .chain(args.iter().copied())
            .collect();
        self.run_inner(Some(cwd), &argv, true, TARGET_TIMEOUT)
    }

    fn run_inner(
        &self,
        cwd: Option<&str>,
        args: &[&str],
        git: bool,
        timeout: Duration,
    ) -> Result<Output, String> {
        let directory = cwd.unwrap_or_default();
        if args
            .first()
            .is_none_or(|arg| arg.is_empty() || arg.starts_with('-'))
            || args.len() > 128
            || args
                .iter()
                .chain([&directory])
                .any(|arg| arg.len() > 8192 || arg.contains('\0'))
            || args.iter().map(|arg| arg.len()).sum::<usize>() + directory.len() > 8192
            || cwd == Some("")
        {
            return Err("Invalid target command or working directory.".into());
        }
        if matches!(self.target, Target::Local) {
            let mut command = Command::new(args[0]);
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                command.creation_flags(0x08000000);
            }
            command.args(&args[1..]);
            if let Some(cwd) = cwd {
                command.current_dir(cwd);
            }
            if git {
                for (name, _) in env::vars_os() {
                    if name
                        .to_string_lossy()
                        .to_ascii_uppercase()
                        .starts_with("GIT_")
                    {
                        command.env_remove(name);
                    }
                }
                command.env("LC_ALL", "C");
            }
            return command_output(command, timeout);
        }
        if cwd.is_some() && !directory.starts_with('/') {
            return Err("Enter an absolute remote working directory.".into());
        }
        let argv = [
            "sh",
            "-c",
            REMOTE_RUN,
            "armetiq",
            directory,
            if git { "git" } else { "run" },
        ]
        .into_iter()
        .chain(args.iter().copied());
        let output = match self.target {
            Target::Local => unreachable!(),
            Target::Wsl { distro } => {
                if !cfg!(windows)
                    || distro.trim().is_empty()
                    || distro.len() > 256
                    || distro.starts_with('-')
                    || distro.chars().any(char::is_control)
                {
                    return Err("Choose an installed WSL distribution.".into());
                }
                let mut command = wsl_command(distro)?;
                command.args(argv);
                command_output(command, timeout)?
            }
            Target::Ssh {
                host,
                port,
                user,
                key,
                stored_password,
            } => {
                let remote_command = argv.map(quote).collect::<Vec<_>>().join(" ");
                run_ssh(
                    host,
                    *port,
                    user,
                    key.as_deref(),
                    *stored_password,
                    &remote_command,
                    self.trust_dir,
                    timeout,
                )?
            }
        };
        remote_output(output)
    }
}

fn remote_output(mut output: Output) -> Result<Output, String> {
    let unknown = "Could not confirm the remote command outcome. Check the connection and working directory before retrying.";
    if !output.status.success() {
        return Err(unknown.into());
    }
    let marker = output
        .stderr
        .windows(EXIT_MARKER.len())
        .rposition(|part| part == EXIT_MARKER)
        .ok_or(unknown)?;
    let code = output.stderr[marker + EXIT_MARKER.len()..]
        .strip_suffix(b"\n")
        .filter(|code| (1..=3).contains(&code.len()) && code.iter().all(u8::is_ascii_digit))
        .and_then(|code| std::str::from_utf8(code).ok()?.parse::<u8>().ok())
        .ok_or(unknown)?;
    output.stderr.truncate(marker);
    output.status = posix_exit_status(code);
    Ok(output)
}

impl GitTarget for Runner<'_> {
    fn git(&self, cwd: &str, args: &[&str]) -> Result<Output, String> {
        if args.len() >= 128 {
            return Err("Too many Git arguments.".into());
        }
        let argv: Vec<_> = std::iter::once("git").chain(args.iter().copied()).collect();
        self.run_inner(Some(cwd), &argv, true, TARGET_TIMEOUT)
    }

    fn path_exists(&self, path: &str) -> Result<bool, String> {
        if path.len() > 4096 || path.contains('\0') {
            return Err("Invalid path.".into());
        }
        if matches!(self.target, Target::Local) {
            let path = Path::new(path);
            if !path.is_absolute() {
                return Err("Enter an absolute local path.".into());
            }
            let path: PathBuf = path.components().collect();
            return match fs::symlink_metadata(path) {
                Ok(_) => Ok(true),
                Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
                Err(error) => Err(format!("Could not check the local path ({error}).")),
            };
        }
        if !path.starts_with('/') {
            return Err("Enter an absolute remote path.".into());
        }
        let path = path.trim_end_matches('/');
        let path = if path.is_empty() { "/" } else { path };
        match self
            .run(None, &["sh", "-c", PATH_PROBE, "armetiq", path])?
            .status
            .code()
        {
            Some(0) => Ok(true),
            Some(1) => Ok(false),
            _ => Err(
                "Could not check the remote path. Check its permissions and parent directories."
                    .into(),
            ),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_exit_255_only_when_the_launcher_confirms_it() {
        let completed = Output {
            status: posix_exit_status(0),
            stdout: b"result".to_vec(),
            stderr: b"detail\nARMETIQ_EXIT=255\n".to_vec(),
        };
        let mut interrupted = completed.clone();
        interrupted.status = posix_exit_status(255);
        assert!(remote_output(interrupted).is_err());

        let mut unconfirmed = completed.clone();
        unconfirmed.stderr.pop();
        assert!(remote_output(unconfirmed).is_err());

        let output = remote_output(completed).unwrap();
        assert_eq!(output.status.code(), Some(255));
        assert_eq!(output.stdout, b"result");
        assert_eq!(output.stderr, b"detail");
    }
}
