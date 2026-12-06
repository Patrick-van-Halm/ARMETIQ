//! Worktrees of SSH folders live on the SSH machine, in `~/.armetiq-server/worktrees/<key>`.

use super::ssh_workspace::{connect, ssh_location, ssh_root};
use crate::workspace::{Checkout, Workspace, WorktreeAction};
use std::path::{Path, PathBuf};

/// The folder for ARMETIQ's worktrees of an SSH workspace, as a workspace path.
pub fn worktrees_directory(main_root: &Path, key: &str) -> Result<PathBuf, String> {
    let (account, _) = ssh_location(main_root).ok_or("This is not an SSH folder.")?;
    let (connection, _) = connect(main_root)?;
    let home = connection.info().home.trim_end_matches('/').to_owned();
    Ok(ssh_root(
        &account,
        &format!("{home}/.armetiq-server/worktrees/{key}"),
    ))
}

/// Linux path of a workspace path on the SSH machine.
pub fn linux_path(path: &Path) -> Result<String, String> {
    ssh_location(path)
        .map(|(_, linux)| linux)
        .ok_or_else(|| "This is not an SSH folder.".into())
}

const PREPARE: &str = r#"
mkdir -p -m 700 -- "$1" || exit 4
cd -P -- "$1" || exit 4
if [ -e "$2" ] || [ -L "$2" ]; then exit 3; fi
printf '%s/%s\n' "$PWD" "$2"
"#;

/// Prepares a new worktree destination and returns its Linux and workspace paths.
pub fn new_worktree(directory: &Path, name: &str) -> Result<(String, PathBuf), String> {
    let (account, _) = ssh_location(directory).ok_or("This is not an SSH folder.")?;
    let (connection, linux) = connect(directory)?;
    let output = connection.exec("sh", &["-c", PREPARE, "armetiq", &linux, name], None)?;
    match output.status.code() {
        Some(0) => String::from_utf8(output.stdout)
            .ok()
            .and_then(|path| path.strip_suffix('\n').map(str::to_owned))
            .filter(|path| path.starts_with('/'))
            .map(|path| {
                let root = ssh_root(&account, &path);
                (path, root)
            })
            .ok_or_else(|| "The SSH machine reported an unexpected worktree path.".into()),
        Some(3) => Err(format!("A worktree folder named {name} already exists.")),
        _ => Err("Could not prepare the worktrees folder on the SSH machine.".into()),
    }
}

/// The checkouts of an SSH workspace, as `workspace::list_checkouts` lists local ones.
pub fn checkouts(workspace: &Workspace, directory: &Path) -> Result<Vec<Checkout>, String> {
    let (account, _) = ssh_location(&workspace.root).ok_or("This is not an SSH folder.")?;
    let (connection, managed) = connect(directory)?;
    // Git records real paths, so compare against the folder's real path (if it exists yet).
    let real = connection.exec(
        "sh",
        &[
            "-c",
            r#"cd -P -- "$1" 2>/dev/null && pwd"#,
            "armetiq",
            &managed,
        ],
        None,
    )?;
    let managed = String::from_utf8(real.stdout)
        .ok()
        .and_then(|path| path.strip_suffix('\n').map(str::to_owned))
        .filter(|path| real.status.success() && path.starts_with('/'));
    let output =
        super::ssh_workspace::git(&workspace.root, &["worktree", "list", "--porcelain", "-z"])?;
    if !output.status.success() {
        return Err(format!(
            "Git could not list worktrees: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    let fields: Vec<&[u8]> = output.stdout.split(|&byte| byte == 0).collect();
    let mut records = fields.split(|field| field.is_empty());
    let branch = |record: &[&[u8]]| {
        record.iter().find_map(|field| {
            let name = field.strip_prefix(b"branch refs/heads/")?;
            std::str::from_utf8(name).ok().map(str::to_owned)
        })
    };
    let mut checkouts = vec![Checkout {
        root: workspace.main_root.clone(),
        branch: records.next().and_then(branch),
        worktree_action: None,
        locked: false,
    }];
    let has = |record: &[&[u8]], flag: &[u8]| {
        record.iter().any(|field| {
            field
                .strip_prefix(flag)
                .is_some_and(|rest| rest.is_empty() || rest.starts_with(b" "))
        })
    };
    checkouts.extend(records.filter_map(|record| {
        let path = std::str::from_utf8(record.first()?.strip_prefix(b"worktree ")?).ok()?;
        if !path.starts_with('/') {
            return None;
        }
        let in_managed = managed.as_deref().is_some_and(|dir| {
            path.rsplit_once('/')
                .is_some_and(|(parent, _)| parent == dir)
        });
        let action = match (has(record, b"prunable"), in_managed) {
            (true, true) => Some(WorktreeAction::Cleanup),
            (true, false) => return None,
            (false, _) => Some(WorktreeAction::Delete),
        };
        Some(Checkout {
            root: ssh_root(&account, path),
            branch: branch(record),
            worktree_action: action,
            locked: has(record, b"locked"),
        })
    }));
    Ok(checkouts)
}
