//! SSH workspaces. An SSH folder has no Windows path, so ARMETIQ names it
//! `\\?\armetiq-ssh\<user>@<host>:<port>\<Linux path>`. Windows can't open that path, so a file
//! call that misses a remote branch fails at once instead of reaching the network. Session
//! storage, which is keyed by the path's text, works unchanged. Git, the file tree and terminals
//! reach the folder through the ARMETIQ server. The connection details are saved in
//! `remote-targets.json` so a restored workspace can reconnect.

use super::connection::Connection;
use crate::{
    stack_target::Target,
    workspace::{MissingRepo, NOT_GIT_REPOSITORY, Workspace},
};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    process::Output,
    sync::{Arc, Mutex, OnceLock},
};

const PREFIX: &str = r"\\?\armetiq-ssh\";
const TARGETS: &str = "remote-targets.json";

static DATA: OnceLock<PathBuf> = OnceLock::new();
static SAVING: Mutex<()> = Mutex::new(());

/// Records ARMETIQ's app data folder, where connections and the engine install live.
pub fn init(data: PathBuf) {
    let _ = DATA.set(data);
}

pub(super) fn data() -> Result<&'static Path, String> {
    DATA.get()
        .map(PathBuf::as_path)
        .ok_or_else(|| "ARMETIQ is still starting. Try again in a moment.".into())
}

fn account(target: &Target) -> Option<String> {
    match target {
        Target::Ssh {
            host, port, user, ..
        } => Some(format!("{user}@{}:{port}", host.to_ascii_lowercase())),
        _ => None,
    }
}

/// The workspace path for a Linux folder on an SSH account.
pub(super) fn ssh_root(account: &str, path: &str) -> PathBuf {
    let path = path.trim_end_matches('/');
    PathBuf::from(format!("{PREFIX}{account}{}", path.replace('/', "\\")))
}

/// The account and Linux path of an SSH workspace path.
pub fn ssh_location(path: &Path) -> Option<(String, String)> {
    let rest = path.to_str()?.strip_prefix(PREFIX)?;
    let (account, rest) = rest.split_once('\\').unwrap_or((rest, ""));
    if account.is_empty() || !account.contains('@') {
        return None;
    }
    let rest = rest.trim_end_matches('\\').replace('\\', "/");
    Some((account.to_owned(), format!("/{rest}")))
}

fn targets() -> Result<BTreeMap<String, Target>, String> {
    match fs::read(data()?.join(TARGETS)) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes).unwrap_or_default()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
        Err(error) => Err(format!("Could not read saved SSH connections: {error}")),
    }
}

fn remember(account: String, target: Target) -> Result<(), String> {
    let _saving = SAVING
        .lock()
        .map_err(|_| "Could not save the SSH connection.")?;
    let mut saved = targets()?;
    saved.insert(account, target);
    let data = data()?;
    let file = tempfile::NamedTempFile::new_in(data)
        .map_err(|err| format!("Could not save the SSH connection: {err}"))?;
    serde_json::to_writer(file.as_file(), &saved).map_err(|err| err.to_string())?;
    file.persist(data.join(TARGETS))
        .map_err(|err| format!("Could not save the SSH connection: {err}"))?;
    Ok(())
}

/// The SSH workspace path without registering or making a connection.
pub(crate) fn member_virtual_root(target: &Target, path: &str) -> Result<PathBuf, String> {
    let account = account(target).ok_or("This is not an SSH target.")?;
    Ok(ssh_root(&account, path))
}

/// The workspace path for a stack's SSH repository, saving its connection for file access.
pub fn member_root(target: Target, path: &str) -> Result<PathBuf, String> {
    let account = account(&target).ok_or("This is not an SSH target.")?;
    let root = ssh_root(&account, path);
    if targets()?.get(&account) != Some(&target) {
        remember(account, target)?;
    }
    Ok(root)
}

/// The connection target and Linux path of an SSH workspace path.
pub(crate) fn target_for(root: &Path) -> Result<Option<(Target, String)>, String> {
    let Some((account, path)) = ssh_location(root) else {
        return Ok(None);
    };
    let target = targets()?.remove(&account).ok_or(
        "ARMETIQ no longer has this SSH connection. Open the folder again from Open remote folder.",
    )?;
    Ok(Some((target, path)))
}

pub(super) fn connect(root: &Path) -> Result<(Arc<Connection>, String), String> {
    let (target, path) = target_for(root)?.ok_or("This is not an SSH folder.")?;
    let remote = super::engine::connect(data()?, &target)?;
    Ok((remote.connection.clone(), path))
}

/// Runs Git in an SSH folder.
pub fn git(root: &Path, args: &[&str]) -> Result<Output, String> {
    let (connection, path) = connect(root)?;
    connection.exec("git", args, Some(&path))
}

pub(crate) fn run_worktree(
    root: &Path,
    args: &[&str],
    timeout: std::time::Duration,
) -> Result<Output, String> {
    let (target, path) = target_for(root)?.ok_or("This is not an SSH folder.")?;
    let runner = crate::stack_target::Runner {
        target: &target,
        trust_dir: &data()?.join("ssh"),
    };
    runner.run_at_with_timeout(&path, args, timeout)
}

const RESOLVE: &str = r#"
cd -P -- "$1" 2>/dev/null || exit 3
export LC_ALL=C GIT_DISCOVERY_ACROSS_FILESYSTEM=1
init=0
if inside=$(git rev-parse --is-inside-work-tree 2>&1); then
    [ "$inside" = true ] || exit 4
else
    case "$inside" in
        'fatal: not a git repository (or any of the parent directories): .git') [ "$2" = init ] || exit 7 ;;
        *) printf '%s\n' "$inside" >&2; exit 6 ;;
    esac
    git init --quiet --template= || exit 5
    init=1
fi
printf '%s\n%s\n' "$PWD" "$init"
git rev-parse --path-format=absolute --show-toplevel --absolute-git-dir --git-common-dir || exit 6
git symbolic-ref --quiet HEAD || printf '\n'
"#;

/// Opens an SSH folder as a workspace, as `workspace::open` does for a local one.
pub fn resolve(path: &Path, missing: MissingRepo) -> Result<Workspace, String> {
    let (account, linux) = ssh_location(path).ok_or("This is not an SSH folder.")?;
    let (connection, _) = connect(path)?;
    let init = if missing == MissingRepo::Init {
        "init"
    } else {
        ""
    };
    let output = connection.exec("sh", &["-c", RESOLVE, "armetiq", &linux, init], None)?;
    match output.status.code() {
        Some(0) => (),
        Some(3) => {
            return Err(format!(
                "Cannot open {linux} on the SSH machine. Check that it exists and you can read it."
            ));
        }
        Some(4 | 7) if missing == MissingRepo::Reject => {
            return Err(format!("Checkout is no longer a Git worktree: {linux}"));
        }
        Some(4) => return Err("Selected folder is not inside a Git worktree.".into()),
        Some(7) => return Err(NOT_GIT_REPOSITORY.into()),
        _ => {
            let detail = String::from_utf8_lossy(&output.stderr);
            return Err(format!(
                "Git could not open this SSH folder: {}",
                detail.trim()
            ));
        }
    }
    let text = String::from_utf8(output.stdout).map_err(|_| "Git path is not UTF-8.")?;
    resolved_workspace(&account, &text, |selected, root, common_dir| {
        main_worktree(&connection, selected, root, common_dir)
    })
}

fn resolved_workspace(
    account: &str,
    text: &str,
    main_worktree: impl FnOnce(&str, &str, &str) -> Result<String, String>,
) -> Result<Workspace, String> {
    let lines: Vec<&str> = text.split('\n').collect();
    let [selected, initialized, root, git_dir, common_dir, head, ..] = lines[..] else {
        return Err("Git returned an incomplete response.".into());
    };
    if ![selected, root, git_dir, common_dir]
        .iter()
        .all(|path| path.starts_with('/'))
    {
        return Err("Git did not report an absolute directory.".into());
    }
    let inside = |path: &str, parent: &str| {
        path == parent || path.starts_with(&format!("{}/", parent.trim_end_matches('/')))
    };
    if !inside(selected, root) {
        return Err("Git reported a worktree outside the selected folder's ancestry.".into());
    }
    let main_root = if git_dir != common_dir {
        main_worktree(selected, root, common_dir)?
    } else {
        root.to_owned()
    };
    let branch = match head {
        "" => None,
        head => Some(
            head.strip_prefix("refs/heads/")
                .filter(|name| !name.is_empty())
                .ok_or("Git HEAD does not point to a local branch.")?
                .to_owned(),
        ),
    };
    Ok(Workspace::project(
        ssh_root(account, selected),
        ssh_root(account, root),
        ssh_root(account, &main_root),
        branch,
        initialized == "1",
    ))
}

fn main_worktree(
    connection: &Connection,
    selected: &str,
    root: &str,
    common_dir: &str,
) -> Result<String, String> {
    let output = connection.exec(
        "git",
        &["worktree", "list", "--porcelain", "-z"],
        Some(selected),
    )?;
    if !output.status.success() {
        return Err(format!(
            "Git could not list SSH worktrees: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    let text = std::str::from_utf8(&output.stdout).map_err(|_| "Git path is not UTF-8.")?;
    let mut fields = text.split('\0').take_while(|field| !field.is_empty());
    let main = fields
        .next()
        .and_then(|field| field.strip_prefix("worktree "))
        .filter(|main| main.starts_with('/') && *main != common_dir && *main != root)
        .ok_or("Could not find the main worktree of this SSH checkout.")?;
    if fields.any(|field| field == "bare") {
        return Err("Linked worktree belongs to a bare repository with no main checkout.".into());
    }
    Ok(main.to_owned())
}

/// A workspace-relative path in Linux form, refusing anything that leaves the folder.
fn relative(path: &str) -> Result<String, String> {
    if path.starts_with('/') || path.contains('\0') || path.split('/').any(|part| part == "..") {
        return Err("Only paths inside the workspace can be opened.".into());
    }
    Ok(path
        .split('/')
        .filter(|part| !matches!(*part, "" | "."))
        .collect::<Vec<_>>()
        .join("/"))
}

/// Folder entries in an SSH workspace: (name, is folder).
pub fn list_dir(root: &Path, path: &str) -> Result<Vec<(String, bool)>, String> {
    let (connection, linux) = connect(root)?;
    let reply = connection
        .request(
            "ls",
            serde_json::json!({"root": linux, "path": relative(path)?}),
        )
        .map_err(|err| format!("Could not read this folder: {err}"))?;
    Ok(reply
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|entry| Some((entry["name"].as_str()?.to_owned(), entry["dir"].as_bool()?)))
        .collect())
}

/// The first `limit` bytes of a file in an SSH workspace and its size, or `None` if it is missing.
pub fn read_file(root: &Path, path: &str, limit: u64) -> Result<Option<(Vec<u8>, u64)>, String> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    let (connection, linux) = connect(root)?;
    let reply = connection
        .request(
            "read",
            serde_json::json!({"root": linux, "path": relative(path)?, "limit": limit}),
        )
        .map_err(|err| format!("Could not open this file: {err}"))?;
    if reply.is_null() {
        return Ok(None);
    }
    let data = STANDARD
        .decode(reply["data"].as_str().unwrap_or_default())
        .map_err(|_| "The remote machine returned an unreadable file.")?;
    Ok(Some((data, reply["size"].as_u64().unwrap_or_default())))
}

pub(crate) fn quote_login_shell(value: &str) -> String {
    // Escape backslashes outside single quotes, where fish and sh parse them alike.
    value
        .split('\\')
        .map(crate::remote_folders::quote)
        .collect::<Vec<_>>()
        .join("\\\\")
}

/// The `ssh` command for an interactive terminal that runs `command` (a shell command line) in
/// the SSH folder `root`.
pub fn ssh_terminal(root: &Path, command: &str) -> Result<portable_pty::CommandBuilder, String> {
    let (target, path) = target_for(root)?.ok_or("This is not an SSH folder.")?;
    let Target::Ssh {
        host,
        port,
        user,
        key,
        stored_password,
    } = &target
    else {
        return Err("This is not an SSH folder.".into());
    };
    let script = format!("cd -- {} && {command}", crate::remote_folders::quote(&path));
    // OpenSSH runs this through the login shell first, which may be fish.
    let remote = format!("exec /bin/sh -c {}", quote_login_shell(&script));
    // Known hosts are only read, so the lock isn't needed once the command is built.
    let (ssh, _lock) = crate::remote_folders::ssh_stream(
        host,
        *port,
        user,
        key.as_deref(),
        *stored_password,
        &remote,
        &data()?.join("ssh"),
    )?;
    // A terminal needs a remote pseudo-terminal, which `-T` turns off.
    let mut terminal = portable_pty::CommandBuilder::new(ssh.get_program());
    terminal.args(ssh.get_args().map(|arg| {
        if arg == "-T" {
            "-tt".into()
        } else {
            arg.to_owned()
        }
    }));
    // Password sign-in passes the askpass settings through the environment.
    for (name, value) in ssh.get_envs() {
        if let Some(value) = value {
            terminal.env(name, value);
        }
    }
    Ok(terminal)
}

/// Saves an SSH connection and returns the workspace path for one of its folders.
#[tauri::command]
pub async fn open_ssh_folder(target: Target, path: String) -> Result<PathBuf, String> {
    crate::run_blocking(move || {
        // A password connection signs in with the password saved in Windows Credential Manager.
        let Target::Ssh { .. } = &target else {
            return Err("Choose an SSH connection.".into());
        };
        if !path.starts_with('/') || path.contains(['\0', '\\']) || path.len() > 4096 {
            return Err("Enter an absolute remote path, such as /home/user.".into());
        }
        let account = account(&target).ok_or("Choose an SSH connection.")?;
        remember(account.clone(), target)?;
        Ok(ssh_root(&account, &path))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opens_a_child_of_an_ssh_checkout_as_its_own_project() {
        let account = "me@example.com:22";
        let child = "/checkout/app";
        let workspace = resolved_workspace(
            account,
            "/checkout/app\n0\n/checkout\n/repo/.git/worktrees/checkout\n/repo/.git\nrefs/heads/topic\n",
            |cwd, _, _| {
                assert_eq!(cwd, child);
                Ok("/repo".into())
            },
        )
        .unwrap();
        assert_eq!(workspace.selected_path, ssh_root(account, child));
        assert_eq!(workspace.root, workspace.selected_path);
        assert_eq!(workspace.main_root, workspace.selected_path);
        assert_eq!(workspace.branch.as_deref(), Some("topic"));
        assert!(!workspace.initialized);
        assert!(!workspace.linked);
    }

    #[test]
    fn names_ssh_folders_with_paths_windows_cannot_open() {
        let root = ssh_root("me@example.com:22", "/home/me/app/");
        assert_eq!(
            root,
            Path::new(r"\\?\armetiq-ssh\me@example.com:22\home\me\app")
        );
        assert!(root.is_absolute());
        assert!(fs::metadata(&root).is_err());
        assert_eq!(
            ssh_location(&root),
            Some(("me@example.com:22".into(), "/home/me/app".into()))
        );
        assert_eq!(
            ssh_location(&ssh_root("me@[::1]:2222", "/")),
            Some(("me@[::1]:2222".into(), "/".into()))
        );
        assert_eq!(ssh_location(Path::new(r"C:\Users")), None);
        assert_eq!(relative(r"src/a\b").unwrap(), r"src/a\b");
        assert_eq!(relative("").unwrap(), "");
        assert!(relative("../etc").is_err());
        assert!(relative("/etc").is_err());
    }
}
