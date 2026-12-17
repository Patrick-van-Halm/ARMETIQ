use crate::{remote_folders, remote_server, stack_target::Runner, workspace};
use serde::Deserialize;
use std::{
    collections::HashMap,
    fs::{self, File, Metadata, OpenOptions},
    io::{self, ErrorKind},
    path::{Path, PathBuf},
    process::Output,
    time::Duration,
};

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct Settings {
    copy_ignored_paths: Vec<String>,
    after_create: String,
    before_remove: String,
}

pub(crate) type Projects = HashMap<String, Settings>;

pub(crate) struct Lifecycle<'a> {
    settings: Option<&'a Settings>,
    main: &'a Path,
    runner: Option<&'a Runner<'a>>,
}

impl<'a> Lifecycle<'a> {
    pub(crate) fn new(
        projects: &'a Projects,
        main: &'a Path,
        runner: Option<&'a Runner<'a>>,
    ) -> Self {
        let settings = main
            .to_str()
            .and_then(|path| projects.get(path))
            .or_else(|| {
                let key = windows_project_key(main)?;
                projects
                    .iter()
                    .filter(|(candidate, _)| {
                        windows_project_key(Path::new(candidate)).as_ref() == Some(&key)
                    })
                    .min_by_key(|(candidate, _)| *candidate)
                    .map(|(_, settings)| settings)
            });
        Self {
            settings,
            main,
            runner,
        }
    }

    pub(crate) fn copies_ignored_paths(&self) -> bool {
        self.settings
            .is_some_and(|settings| !settings.copy_ignored_paths.is_empty())
    }

    pub(crate) fn after_create(&self, root: &Path) -> Result<(), String> {
        let Some(settings) = self.settings else {
            return Ok(());
        };
        let paths = settings
            .copy_ignored_paths
            .iter()
            .map(|path| path.trim())
            .filter(|path| !path.is_empty())
            .map(|path| path.strip_suffix('/').unwrap_or(path));
        for path in paths.clone() {
            if !path.split('/').all(safe_component) {
                return Err(format!(
                    "Use a repository-relative ignored path, not {path:?}."
                ));
            }
        }
        for path in paths {
            self.copy(root, path)
                .map_err(|error| format!("Could not copy ignored path {path:?}: {error}"))?;
        }
        self.hooks(root, "After-create", &settings.after_create)
            .map(drop)
    }

    pub(crate) fn before_remove(&self, root: &Path) -> Result<bool, String> {
        let Some(settings) = self.settings else {
            return Ok(false);
        };
        self.hooks(root, "Before-remove", &settings.before_remove)
    }

    fn copy(&self, root: &Path, path: &str) -> Result<(), String> {
        if let Some(main) = linux_path(self.main) {
            let output = self.linux(root, &["sh", "-c", COPY_IGNORED, "armetiq", &main, path])?;
            return successful(&output);
        }
        let Some((source, meta)) = source_item(self.main, path)? else {
            return Ok(());
        };
        let literal = format!(":(top,literal){path}");
        let tracked = workspace::checked_git(self.main, &["ls-files", "-z", "--", &literal])?;
        if !tracked.stdout.is_empty() {
            return Err("The source contains tracked files.".into());
        }
        let ignored_path = format!("./{path}");
        let ignored = workspace::git(self.main, &["check-ignore", "--quiet", "--", &ignored_path])?;
        if ignored.status.code() == Some(1) {
            return Err("The source is not ignored by Git.".into());
        }
        successful(&ignored)?;
        let mut destination = root.to_path_buf();
        let mut parts = path.split('/').peekable();
        while let Some(part) = parts.next() {
            destination.push(part);
            if parts.peek().is_some() {
                require_directory(&destination).map_err(|error| error.to_string())?;
            }
        }
        copy_new(&source, &meta, &destination).map_err(|error| error.to_string())
    }

    fn hooks(&self, root: &Path, stage: &str, commands: &str) -> Result<bool, String> {
        let mut ran = false;
        for (index, line) in commands.lines().enumerate() {
            let line = line.trim();
            if line.is_empty() {
                continue;
            }
            let result = if linux_path(root).is_some() {
                self.linux(root, &["sh", "-c", line])
            } else {
                local_hook(root, line)
            };
            result
                .and_then(|output| successful(&output))
                .map_err(|error| {
                    format!(
                        "{stage} command on line {} failed in {}: {error}",
                        index + 1,
                        root.display()
                    )
                })?;
            ran = true;
        }
        Ok(ran)
    }

    fn linux(&self, root: &Path, args: &[&str]) -> Result<Output, String> {
        if let Some(runner) = self.runner {
            let path = linux_path(root).ok_or("Missing Linux worktree path.")?;
            return runner.run_at_with_timeout(&path, args, HOOK_TIMEOUT);
        }
        if let Some((distro, path)) = remote_server::wsl_location(root) {
            let mut command = remote_folders::wsl_command(&distro)?;
            command.args([
                "sh",
                "-c",
                "cd -P -- \"$1\" && shift && exec \"$@\"",
                "armetiq",
                &path,
            ]);
            command.args(args);
            return remote_folders::command_output(command, HOOK_TIMEOUT);
        }
        remote_server::ssh_workspace::run_worktree(root, args, HOOK_TIMEOUT)
    }
}

const HOOK_TIMEOUT: Duration = Duration::from_secs(15 * 60);

fn linux_path(path: &Path) -> Option<String> {
    remote_server::wsl_location(path)
        .map(|(_, path)| path)
        .or_else(|| remote_server::ssh_location(path).map(|(_, path)| path))
}

fn windows_project_key(path: &Path) -> Option<String> {
    if let Some((distro, path)) = remote_server::wsl_location(path) {
        return Some(format!("wsl:{}:{path}", distro.to_ascii_lowercase()));
    }
    if !cfg!(windows) || remote_server::ssh_location(path).is_some() {
        return None;
    }
    let path = path.to_str()?.replace('/', "\\");
    let path = if let Some(unc) = path.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{unc}")
    } else {
        path.strip_prefix(r"\\?\").unwrap_or(&path).to_owned()
    };
    Some(path)
}

fn local_hook(root: &Path, line: &str) -> Result<Output, String> {
    #[cfg(windows)]
    let command = {
        use std::os::windows::process::CommandExt;
        let path = root.to_str().ok_or("The worktree path is not UTF-8.")?;
        let path = path.strip_prefix(r"\\?\").unwrap_or(path);
        if !path
            .as_bytes()
            .get(1..3)
            .is_some_and(|prefix| prefix == b":\\" || prefix == b":/")
        {
            return Err("Command Prompt cannot run worktree hooks in a network folder.".into());
        }
        let mut command = remote_folders::program("cmd.exe")?;
        command.current_dir(path);
        command
            .args(["/d", "/v:off", "/s", "/c"])
            .raw_arg(format!("\"{line}\""));
        command
    };
    #[cfg(not(windows))]
    let command = {
        let mut command = remote_folders::program("/bin/sh")?;
        command.args(["-c", line]).current_dir(root);
        command
    };
    remote_folders::command_output(command, HOOK_TIMEOUT)
}

fn successful(output: &Output) -> Result<(), String> {
    if output.status.success() {
        return Ok(());
    }
    let detail = String::from_utf8_lossy(&output.stderr);
    let detail: String = detail.trim().chars().take(500).collect();
    if detail.is_empty() {
        Err(format!("{}.", output.status))
    } else {
        Err(format!("{}: {detail}", output.status))
    }
}

fn safe_component(part: &str) -> bool {
    !part.is_empty()
        && !matches!(part, "." | "..")
        && !part.eq_ignore_ascii_case(".git")
        && !part.ends_with(['.', ' '])
        && !part.contains(['\\', ':', '<', '>', '"', '|', '?', '*'])
        && !part.chars().any(char::is_control)
        && (!cfg!(windows) || !windows_device(part))
}

fn windows_device(part: &str) -> bool {
    let base = part
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    matches!(
        base.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || base
        .strip_prefix("COM")
        .or_else(|| base.strip_prefix("LPT"))
        .is_some_and(|tail| {
            matches!(tail, "¹" | "²" | "³")
                || (tail.len() == 1 && tail.as_bytes()[0].is_ascii_digit())
        })
}

fn ordinary(meta: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return false;
        } // FILE_ATTRIBUTE_REPARSE_POINT
    }
    meta.is_file() || meta.is_dir()
}

fn source_item(root: &Path, path: &str) -> Result<Option<(PathBuf, Metadata)>, String> {
    let mut source = root.to_path_buf();
    let mut parts = path.split('/').peekable();
    while let Some(part) = parts.next() {
        source.push(part);
        let meta = match fs::symlink_metadata(&source) {
            Ok(meta) => meta,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error.to_string()),
        };
        if !ordinary(&meta) || (parts.peek().is_some() && !meta.is_dir()) {
            return Err("The source includes a link or unsupported file type.".into());
        }
        if parts.peek().is_none() {
            return Ok(Some((source, meta)));
        }
    }
    Ok(None)
}

fn require_directory(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(meta) if ordinary(&meta) && meta.is_dir() => Ok(()),
        Ok(_) => Err(io::Error::other(
            "A destination parent is not an ordinary directory.",
        )),
        Err(error) if error.kind() == ErrorKind::NotFound => fs::create_dir(path),
        Err(error) => Err(error),
    }
}

fn copy_new(source: &Path, meta: &Metadata, destination: &Path) -> io::Result<()> {
    if !ordinary(meta) {
        return Err(io::Error::other(
            "The source includes a link or unsupported file type.",
        ));
    }
    if meta.is_dir() {
        fs::create_dir(destination)?;
        for entry in fs::read_dir(source)? {
            let entry = entry?;
            let name = entry.file_name();
            if name.to_str().is_none_or(|name| !safe_component(name)) {
                return Err(io::Error::other(
                    "An ignored directory contains an unsupported path.",
                ));
            }
            copy_new(
                &entry.path(),
                &fs::symlink_metadata(entry.path())?,
                &destination.join(name),
            )?;
        }
        return Ok(());
    }
    let mut input = File::open(source)?;
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut output = options.open(destination)?;
    io::copy(&mut input, &mut output)?;
    #[cfg(unix)]
    output.set_permissions(meta.permissions())?;
    Ok(())
}

#[cfg(test)]
#[path = "worktree_lifecycle_tests.rs"]
mod tests;

// Validate the real source and destination on the target, not on the desktop.
const COPY_IGNORED: &str = r#"
set -eu
fail() { printf '%s\n' "$1" >&2; exit 1; }
main=$1 rel=$2 source=$1 dest=$PWD
set -f
IFS=/
set -- $rel
unset IFS
for part do
    source=$source/$part
    [ ! -L "$source" ] || fail 'The source includes a symbolic link.'
    [ -e "$source" ] || exit 0
    if [ "$source" != "$main/$rel" ]; then
        [ -d "$source" ] || fail 'A source parent is not a directory.'
    fi
done
[ -f "$source" ] || [ -d "$source" ] || fail 'Unsupported source file type.'
names=$(awk 'BEGIN { for (name in ENVIRON) if (name ~ /^GIT_[A-Za-z0-9_]*$/) print name }')
for name in $names; do unset "$name"; done
tracked=$(git -C "$main" ls-files -- ":(top,literal)$rel")
[ -z "$tracked" ] || fail 'The source contains tracked files.'
if git -C "$main" check-ignore --quiet -- "./$rel"; then :
else fail 'The source could not be verified as ignored by Git.'; fi
unsafe=$(find "$source" \( ! -type f ! -type d -o -iname .git \) -printf x -quit)
[ -z "$unsafe" ] || fail 'The source includes a link, Git metadata, or unsupported file type.'
for part do
    dest=$dest/$part
    if [ "$dest" != "$PWD/$rel" ]; then
        [ ! -L "$dest" ] || fail 'A destination parent is a symbolic link.'
        [ -d "$dest" ] || mkdir -- "$dest"
    fi
done
if [ -e "$dest" ] || [ -L "$dest" ]; then fail 'The destination already exists.'; fi
cp -anT -- "$source" "$dest"
"#;
