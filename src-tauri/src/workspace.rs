use crate::worktree_lifecycle::{Lifecycle, Projects};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::env;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    pub selected_path: PathBuf,
    pub root: PathBuf,
    pub main_root: PathBuf,
    pub branch: Option<String>,
    pub initialized: bool,
    pub linked: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stack_name: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub stack_repos: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub stack_members: Vec<StackMember>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StackMember {
    pub(crate) label: String,
    pub(crate) root: PathBuf,
    pub(crate) main_root: PathBuf,
    pub(crate) path: String,
    pub(crate) environment: String,
}

#[derive(Deserialize, Serialize)]
struct LastWorkspace {
    root: PathBuf,
    main_root: PathBuf,
    session_id: Option<String>,
}

pub fn remember(
    data: &Path,
    workspace: &Workspace,
    session_id: Option<&str>,
) -> Result<(), String> {
    fs::create_dir_all(data).map_err(|err| format!("Could not create desktop app data: {err}"))?;
    let file = tempfile::NamedTempFile::new_in(data)
        .map_err(|err| format!("Could not save last workspace: {err}"))?;
    serde_json::to_writer(
        file.as_file(),
        &LastWorkspace {
            root: workspace.root.clone(),
            main_root: workspace.main_root.clone(),
            session_id: session_id.map(str::to_owned),
        },
    )
    .map_err(|err| format!("Could not save last workspace: {err}"))?;
    file.persist(data.join("last-workspace.json"))
        .map_err(|err| format!("Could not save last workspace: {err}"))?;
    Ok(())
}

pub fn restore(data: &Path) -> Result<Option<(Workspace, Option<String>)>, String> {
    let bytes = match fs::read(data.join("last-workspace.json")) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(format!("Could not read last workspace: {err}")),
    };
    let saved: LastWorkspace =
        serde_json::from_slice(&bytes).map_err(|err| format!("Invalid saved workspace: {err}"))?;
    let workspace = if crate::stack::is_stack(data, &saved.main_root) {
        crate::stack::checkout(&saved.root, &saved.main_root)?
    } else {
        open_checkout(&saved.root, &saved.main_root)?
    };
    Ok(Some((workspace, saved.session_id)))
}

pub fn open_checkout(root: &Path, main_root: &Path) -> Result<Workspace, String> {
    if !root.is_absolute() || !main_root.is_absolute() {
        return Err("Checkout paths must be absolute.".into());
    }
    let workspace = resolve(root, MissingRepo::Reject)?;
    if workspace.root != root || workspace.main_root != main_root {
        return Err("The checkout no longer belongs to the same workspace.".into());
    }
    Ok(workspace)
}

pub fn create_worktree(
    workspace: &Workspace,
    directory: &Path,
    name: &str,
    branch: &str,
    prefix: &str,
    projects: &Projects,
) -> Result<PathBuf, String> {
    let name = name.trim();
    let name = if name.is_empty() {
        let id = uuid::Uuid::new_v4().simple().to_string();
        format!("armetiq-{}", &id[..12])
    } else {
        let upper = name.to_ascii_uppercase();
        if name.len() > 48
            || !name.as_bytes()[0].is_ascii_alphanumeric()
            || !name
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
            || matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            || (upper.len() == 4
                && (upper.starts_with("COM") || upper.starts_with("LPT"))
                && upper.as_bytes()[3].is_ascii_digit())
        {
            return Err("Use 1–48 letters, numbers, dashes, or underscores. Start with a letter or number and avoid Windows device names such as CON.".into());
        }
        name.to_owned()
    };
    let branch = branch.trim();
    let branch = format!(
        "{}{}",
        prefix.trim(),
        if branch.is_empty() { &name } else { branch }
    );
    if branch.len() > 255 {
        return Err("Enter a branch name of at most 255 bytes, including the prefix.".into());
    }
    check_new_branch(&workspace.root, &branch, None)?;
    let args = ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"];
    let output = git(&workspace.root, &args)?;
    let commit = if output.status.success() {
        Some(
            std::str::from_utf8(git_line(&output.stdout)?)
                .map_err(|_| "Git returned an invalid commit ID.")?,
        )
    } else if output.status.code() == Some(1) && output.stderr.is_empty() {
        None
    } else {
        return Err(git_error(&args, &output));
    };
    let remote = ssh(&workspace.root);
    let (path, root) = if remote {
        crate::remote_server::ssh_worktrees::new_worktree(directory, &name)?
    } else {
        let path = new_local_worktree(directory, &name)?;
        let root = PathBuf::from(&path);
        (path, root)
    };
    let path = path.as_str();
    match commit {
        Some(commit) => checked_git(
            &workspace.root,
            &["worktree", "add", "-b", &branch, "--", path, commit],
        )?,
        None => checked_git(
            &workspace.root,
            &["worktree", "add", "--orphan", "-b", &branch, "--", path],
        )?,
    };
    let root = if remote {
        root
    } else {
        canonical_directory(&root)?
    };
    Lifecycle::new(projects, &workspace.main_root, None)
        .after_create(&root)
        .map_err(|error| {
            format!(
                "Worktree created and kept at {}. Setup failed: {error}",
                root.display()
            )
        })?;
    Ok(root)
}

fn ssh(root: &Path) -> bool {
    crate::remote_server::ssh_location(root).is_some()
}

fn new_local_worktree(directory: &Path, name: &str) -> Result<String, String> {
    fs::create_dir_all(directory)
        .map_err(|err| format!("Could not prepare the worktrees folder: {err}"))?;
    let path = directory.join(name);
    match fs::symlink_metadata(&path) {
        Ok(_) => return Err(format!("A worktree folder named {name} already exists.")),
        Err(err) if err.kind() == ErrorKind::NotFound => {}
        Err(err) => return Err(format!("Could not check the worktree folder: {err}")),
    }
    path.into_os_string()
        .into_string()
        .map_err(|_| "The worktree path is not UTF-8.".into())
}

fn check_new_branch(root: &Path, name: &str, renamed: Option<&str>) -> Result<(), String> {
    let checked = checked_git(root, &["check-ref-format", "--branch", name])?;
    if git_line(&checked.stdout)? != name.as_bytes() {
        return Err("Enter a branch name, not a Git shortcut.".into());
    }
    // Git can allow duplicate unborn branches even without force.
    let worktrees = checked_git(root, &["worktree", "list", "--porcelain", "-z"])?;
    if worktrees.stdout.split(|&byte| byte == 0).any(|field| {
        field
            .strip_prefix(b"branch refs/heads/")
            .is_some_and(|branch| {
                renamed.map(str::as_bytes) != Some(branch)
                    && branch.eq_ignore_ascii_case(name.as_bytes())
            })
    }) {
        return Err(format!(
            "The branch {name} is already used by another checkout."
        ));
    }
    Ok(())
}

pub fn rename_worktree(
    workspace: &Workspace,
    root: &Path,
    branch: &str,
    name: &str,
) -> Result<String, String> {
    let checkout = open_checkout(root, &workspace.main_root)?;
    if !checkout.linked || checkout.branch.as_deref() != Some(branch) {
        return Err("The worktree branch changed. Reopen the dialog and try again.".into());
    }
    let name = name.trim();
    if name.is_empty() || name.len() > 255 {
        return Err("Enter a branch name between 1 and 255 bytes.".into());
    }
    if name != branch {
        check_new_branch(root, name, Some(branch))?;
        if name.eq_ignore_ascii_case(branch) {
            // On case-insensitive filesystems, the source ref also appears at the destination.
            let temp = format!("armetiq-rename-{}", uuid::Uuid::new_v4().simple());
            checked_git(root, &["branch", "-m", "--", branch, &temp])?;
            if let Err(error) = checked_git(root, &["branch", "-m", "--", &temp, name]) {
                return match checked_git(root, &["branch", "-m", "--", &temp, branch]) {
                    Ok(_) => Err(error),
                    Err(restore) => Err(format!(
                        "{error}\nCould not restore the original branch name from {temp}: {restore}"
                    )),
                };
            }
        } else {
            checked_git(root, &["branch", "-m", "--", branch, name])?;
        }
    }
    Ok(name.to_owned())
}

#[derive(Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum WorktreeAction {
    Delete,
    Cleanup,
}

pub struct Checkout {
    pub root: PathBuf,
    pub branch: Option<String>,
    pub worktree_action: Option<WorktreeAction>,
    pub locked: bool,
}

pub enum WorktreeRemoval {
    Removed,
    NeedsForce(String),
}

pub fn remove_worktree(
    workspace: &Workspace,
    directory: &Path,
    root: &Path,
    action: WorktreeAction,
    force: bool,
    projects: &Projects,
) -> Result<WorktreeRemoval, String> {
    if root == workspace.root {
        return Err("Switch to Main or another checkout before deleting this worktree.".into());
    }
    let main = open_checkout(&workspace.main_root, &workspace.main_root)?;
    let validate = || -> Result<(), String> {
        let registered = list_checkouts(&main, directory)?
            .into_iter()
            .find(|checkout| checkout.root == root && checkout.worktree_action == Some(action))
            .ok_or(
                "This worktree's folder status changed. Refresh the worktree list and try again.",
            )?;
        if registered.locked {
            return Err("This worktree is locked in Git. Unlock it before removing it.".into());
        }
        // A detached checkout is safe to remove only when its commit is kept by a branch or tag.
        if registered.branch.is_none()
            && (action == WorktreeAction::Cleanup
                || checked_git(
                    root,
                    &[
                        "for-each-ref",
                        "--contains",
                        "HEAD",
                        "--count=1",
                        "--format=%(refname)",
                    ],
                )?
                .stdout
                .is_empty())
        {
            return Err("ARMETIQ cannot remove this detached worktree because its commit is not on any branch or tag. Create a branch for it first.".into());
        }
        if action == WorktreeAction::Delete && !open_checkout(root, &workspace.main_root)?.linked {
            return Err("Only linked worktrees can be deleted.".into());
        }
        Ok(())
    };
    validate()?;
    let path = if ssh(root) {
        crate::remote_server::ssh_worktrees::linux_path(root)?
    } else {
        root.to_str()
            .ok_or("The worktree path is not UTF-8.")?
            .to_owned()
    };
    let path = path.as_str();
    let remove = || checked_git(&main.root, &["worktree", "remove", "--", path]);
    if action == WorktreeAction::Cleanup {
        remove()?;
        return Ok(WorktreeRemoval::Removed);
    }
    // A force retry confirms the normal attempt, which already ran the configured cleanup.
    if !force && Lifecycle::new(projects, &workspace.main_root, None).before_remove(root)? {
        validate()?;
    }
    // Git's non-forced removal still deletes ignored files, so check those too.
    let status = checked_git(
        root,
        &[
            "status",
            "--porcelain",
            "-z",
            "--untracked-files=all",
            "--ignored",
            "--ignore-submodules=none",
        ],
    )?;
    let failure = if status.stdout.is_empty() {
        match remove() {
            Ok(_) => return Ok(WorktreeRemoval::Removed),
            Err(error) => error,
        }
    } else {
        "This worktree has changes or extra files. Commit or move them before deleting it. Ignored files count too.".into()
    };
    if !force {
        return Ok(WorktreeRemoval::NeedsForce(failure));
    }
    // A single --force still respects Git's worktree lock.
    checked_git(&main.root, &["worktree", "remove", "--force", "--", path])?;
    Ok(WorktreeRemoval::Removed)
}

pub fn list_checkouts(workspace: &Workspace, directory: &Path) -> Result<Vec<Checkout>, String> {
    if ssh(&workspace.root) {
        return crate::remote_server::ssh_worktrees::checkouts(workspace, directory);
    }
    // Older builds created worktrees directly in the parent `worktrees` folder.
    let managed: Vec<_> = [Some(directory), directory.parent()]
        .into_iter()
        .flatten()
        .filter_map(|path| canonical_directory(path).ok())
        .collect();
    let output = checked_git(&workspace.root, &["worktree", "list", "--porcelain", "-z"])?;
    let fields: Vec<_> = output.stdout.split(|&byte| byte == 0).collect();
    let branch = |record: &[&[u8]]| {
        record.iter().find_map(|field| {
            let name = field.strip_prefix(b"branch refs/heads/")?;
            std::str::from_utf8(name).ok().map(str::to_owned)
        })
    };
    let mut records = fields.split(|field| field.is_empty());
    let mut checkouts = vec![Checkout {
        root: workspace.main_root.clone(),
        branch: records.next().and_then(branch),
        worktree_action: None,
        locked: false,
    }];
    checkouts.extend(records.filter_map(|record| {
        let reported = reported_worktree_path(record).ok()?;
        let managed_root = (|| {
            let parent = canonical_directory(reported.parent()?).ok()?;
            let name = reported.file_name()?;
            managed
                .iter()
                .find(|directory| parent == **directory)
                .map(|directory| directory.join(name))
        })();
        let (root, worktree_action) = if let Some(root) = linked_worktree_path(record) {
            (root, Some(WorktreeAction::Delete))
        } else {
            let root = managed_root?;
            if !matches!(fs::symlink_metadata(&root), Err(error) if error.kind() == ErrorKind::NotFound) {
                return None;
            }
            (root, Some(WorktreeAction::Cleanup))
        };
        Some(Checkout {
            root,
            branch: branch(record),
            worktree_action,
            locked: record
                .iter()
                .any(|field| *field == b"locked" || field.starts_with(b"locked ")),
        })
    }));
    Ok(checkouts)
}

/// The error for a folder outside any Git repository when the user has not agreed to initialize one.
pub const NOT_GIT_REPOSITORY: &str = "This folder isn't a Git repository yet.";

/// What to do when a folder is not inside any Git repository.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum MissingRepo {
    Init,
    Ask,
    Reject,
}

pub fn open(path: &Path, init_git: bool) -> Result<Workspace, String> {
    resolve(
        path,
        if init_git {
            MissingRepo::Init
        } else {
            MissingRepo::Ask
        },
    )
}

fn resolve(path: &Path, missing: MissingRepo) -> Result<Workspace, String> {
    if crate::remote_server::ssh_location(path).is_some() {
        return crate::remote_server::resolve_ssh(path, missing);
    }
    let selected_path = canonical_directory(path)?;
    let probe = ["rev-parse", "--is-inside-work-tree"];
    let mut discovery = git(&selected_path, &probe)?;
    let initialized = discovery.status.code() == Some(128)
        && discovery.stdout.is_empty()
        && discovery.stderr
            == b"fatal: not a git repository (or any of the parent directories): .git\n";
    if initialized {
        match missing {
            MissingRepo::Init => {}
            MissingRepo::Ask => return Err(NOT_GIT_REPOSITORY.into()),
            MissingRepo::Reject => {
                return Err(format!(
                    "Checkout is no longer a Git worktree: {}",
                    path.display()
                ));
            }
        }
        reject_skipped_metadata(&selected_path, None)?;
        checked_git(&selected_path, &["init", "--quiet", "--template="])?;
        discovery = git(&selected_path, &probe)?;
    }
    if !discovery.status.success() {
        return Err(git_error(&probe, &discovery));
    }
    if discovery.stdout != b"true\n" {
        let bare = checked_git(&selected_path, &["rev-parse", "--is-bare-repository"])?;
        return Err(if bare.stdout == b"true\n" {
            "Cannot open a bare Git repository: it has no worktree.".into()
        } else {
            "Selected folder is not inside a Git worktree.".into()
        });
    }

    let root = git_directory(&selected_path, "--show-toplevel")?;
    if !selected_path.starts_with(&root) {
        return Err("Git reported a worktree outside the selected folder's ancestry.".into());
    }
    reject_skipped_metadata(&selected_path, Some(&root))?;

    let git_dir = git_directory(&selected_path, "--absolute-git-dir")?;
    let common_dir = git_directory(&selected_path, "--git-common-dir")?;
    let linked = git_dir != common_dir;
    let main_root = if linked {
        main_worktree(&root, &common_dir)?
    } else {
        root.clone()
    };

    Ok(Workspace {
        branch: head_branch(&root)?,
        selected_path,
        root,
        main_root,
        initialized,
        linked,
        stack_name: None,
        stack_repos: Vec::new(),
        stack_members: Vec::new(),
    })
}

/// The checkout's current local branch, or `None` for a detached HEAD.
pub(crate) fn head_branch(root: &Path) -> Result<Option<String>, String> {
    let args = ["symbolic-ref", "--quiet", "HEAD"];
    let head = git(root, &args)?;
    if head.status.success() {
        let name = git_line(&head.stdout)?
            .strip_prefix(b"refs/heads/")
            .filter(|name| !name.is_empty())
            .ok_or("Git HEAD does not point to a local branch.")?;
        Ok(Some(
            std::str::from_utf8(name)
                .map_err(|_| "Git branch name is not UTF-8.")?
                .into(),
        ))
    } else if head.status.code() == Some(1) && head.stdout.is_empty() && head.stderr.is_empty() {
        Ok(None) // Detached HEAD. An unborn branch still has a symbolic HEAD.
    } else {
        Err(git_error(&args, &head))
    }
}

fn canonical_directory(path: &Path) -> Result<PathBuf, String> {
    let resolve_error = |error| format!("Cannot access directory {}: {error}", path.display());
    let canonical = fs::canonicalize(path).map_err(resolve_error)?;
    if !fs::metadata(&canonical).map_err(resolve_error)?.is_dir() {
        return Err(format!("Not a directory: {}", path.display()));
    }
    Ok(canonical)
}

fn marker_exists(dir: &Path, name: &str) -> Result<bool, String> {
    let marker = dir.join(name);
    match fs::symlink_metadata(&marker) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
        Err(error) => Err(format!(
            "Cannot inspect Git metadata at {}: {error}",
            marker.display()
        )),
    }
}

fn reject_skipped_metadata(path: &Path, root: Option<&Path>) -> Result<(), String> {
    // Git can skip invalid .git directories and damaged bare repositories during discovery.
    for dir in path.ancestors().take_while(|dir| Some(*dir) != root) {
        if marker_exists(dir, ".git")? {
            return Err(format!(
                "Git could not recognize metadata at {}.",
                dir.join(".git").display()
            ));
        }
        let head = marker_exists(dir, "HEAD")?;
        let objects = marker_exists(dir, "objects")?;
        let refs = marker_exists(dir, "refs")?;
        if (head && (objects || refs)) || (objects && refs) {
            return Err(format!(
                "Git could not recognize possible bare repository metadata in {}.",
                dir.display()
            ));
        }
    }
    Ok(())
}

fn git_line(bytes: &[u8]) -> Result<&[u8], String> {
    bytes
        .strip_suffix(b"\n")
        .ok_or_else(|| "Git returned an incomplete response.".into())
}

fn directory_from_git(bytes: &[u8]) -> Result<PathBuf, String> {
    let path = Path::new(std::str::from_utf8(bytes).map_err(|_| "Git path is not UTF-8.")?);
    if !path.is_absolute() {
        return Err("Git did not report an absolute directory.".into());
    }
    canonical_directory(path)
}

pub(crate) fn git_directory(path: &Path, option: &str) -> Result<PathBuf, String> {
    let output = checked_git(path, &["rev-parse", "--path-format=absolute", option])?;
    directory_from_git(git_line(&output.stdout)?)
}

fn reported_worktree_path<'a>(record: &[&'a [u8]]) -> Result<&'a Path, String> {
    let path = record
        .first()
        .and_then(|field| field.strip_prefix(b"worktree "))
        .ok_or("Git did not report a worktree path.")?;
    let path = Path::new(std::str::from_utf8(path).map_err(|_| "Git path is not UTF-8.")?);
    if !path.is_absolute() {
        return Err("Git did not report an absolute directory.".into());
    }
    Ok(path)
}

fn worktree_path(record: &[&[u8]]) -> Result<PathBuf, String> {
    canonical_directory(reported_worktree_path(record)?)
}

fn linked_worktree_path(record: &[&[u8]]) -> Option<PathBuf> {
    if record
        .iter()
        .any(|field| *field == b"prunable" || field.starts_with(b"prunable "))
    {
        return None;
    }
    worktree_path(record).ok()
}

fn main_worktree(root: &Path, common_dir: &Path) -> Result<PathBuf, String> {
    let output = checked_git(root, &["worktree", "list", "--porcelain", "-z"])?;
    let fields: Vec<_> = output.stdout.split(|&byte| byte == 0).collect();
    let mut records = fields.split(|field| field.is_empty());
    let main = records
        .next()
        .ok_or("Git did not report a main worktree.")?;
    if main.contains(&b"bare".as_slice()) {
        return Err("Linked worktree belongs to a bare repository with no main checkout.".into());
    }
    let main_root = worktree_path(main)?;
    // shortcut: Git reports the metadata directory for some separate-git-dir layouts; require an identifiable checkout.
    if main_root == common_dir || main_root == root {
        return Err(
            "Git did not identify a distinct main checkout for the linked worktree.".into(),
        );
    }
    if !records
        .filter_map(linked_worktree_path)
        .any(|path| path == root)
    {
        return Err("Git worktree metadata does not register the selected checkout.".into());
    }
    Ok(main_root)
}

// Run file operations in the checkout's OS: Windows Git changes file modes on
// switch and walks the WSL network share for every untracked-file search.
pub(crate) fn checkout_git(root: &Path, args: &[&str]) -> Result<Output, String> {
    let Some((distro, path)) = crate::remote_server::wsl_location(root) else {
        return git(root, args);
    };
    crate::remote_folders::wsl_command(&distro)?
        .args(["git", "-C", &path])
        .args(args)
        .output()
        .map_err(|error| format!("Could not run Git in WSL: {error}"))
}

pub(crate) fn git(path: &Path, args: &[&str]) -> Result<Output, String> {
    if crate::remote_server::ssh_location(path).is_some() {
        return crate::remote_server::ssh_git(path, args);
    }
    let mut command = Command::new("git");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    // Windows Git treats files owned by a WSL user as unsafe. The user chose this folder.
    if crate::remote_server::wsl_location(path).is_some() {
        command.args(["-c", "safe.directory=*"]);
    }
    command.current_dir(path).args(args);
    // Scope discovery to the selected folder without changing the parent process environment.
    for (key, _) in env::vars_os() {
        if key
            .to_string_lossy()
            .as_bytes()
            .get(..4)
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case(b"GIT_"))
        {
            command.env_remove(key);
        }
    }
    command
        .env("GIT_DISCOVERY_ACROSS_FILESYSTEM", "1")
        .env("LC_ALL", "C")
        .env_remove("LANGUAGE")
        .output()
        .map_err(|error| {
            if error.kind() == ErrorKind::NotFound {
                format!(
                    "Cannot start Git in {}: Git was not found on PATH or the folder disappeared.",
                    path.display()
                )
            } else {
                format!("Cannot run Git in {}: {error}", path.display())
            }
        })
}

pub(crate) fn path_rank(path: &str, query: &str) -> Option<u8> {
    let lower = path.to_lowercase();
    let name = lower.trim_end_matches('/').rsplit('/').next()?;
    if name.starts_with(query) {
        Some(0)
    } else if lower.starts_with(query) {
        Some(1)
    } else if lower.contains(query) {
        Some(2)
    } else {
        None
    }
}

pub fn find_paths(root: &Path, query: &str) -> Result<Vec<String>, String> {
    if query.len() > 1024 {
        return Ok(Vec::new());
    }
    let args = [
        "ls-files",
        "-z",
        "--cached",
        "--others",
        "--exclude-standard",
    ];
    let output = checkout_git(root, &args)?;
    if !output.status.success() {
        return Err(git_error(&args, &output));
    }
    let query = query.replace('\\', "/").to_lowercase();
    let files = output
        .stdout
        .split(|byte| *byte == 0)
        .filter_map(|bytes| std::str::from_utf8(bytes).ok())
        .filter(|path| !path.is_empty() && !path.chars().any(char::is_control));
    let mut folders = HashSet::new();
    for path in files.clone() {
        for (index, _) in path.rmatch_indices('/') {
            if !folders.insert(&path[..=index]) {
                break;
            }
        }
    }
    let mut matches: Vec<_> = files
        .chain(folders)
        .filter_map(|path| path_rank(path, &query).map(|rank| (rank, path)))
        .collect();
    matches.sort_unstable();
    matches.dedup();
    // An SSH folder can't be checked locally; Git listed its files moments ago.
    let remote = crate::remote_server::ssh_location(root).is_some();
    Ok(matches
        .into_iter()
        .filter(|(_, path)| {
            if remote {
                return true;
            }
            let folder = path.ends_with('/');
            root.join(path.trim_end_matches('/'))
                .symlink_metadata()
                .is_ok_and(|meta| {
                    if folder {
                        meta.is_dir()
                    } else {
                        meta.is_file()
                    }
                })
        })
        .take(12)
        .map(|(_, path)| path.to_owned())
        .collect())
}

pub(crate) fn checked_git(path: &Path, args: &[&str]) -> Result<Output, String> {
    let output = git(path, args)?;
    if output.status.success() {
        Ok(output)
    } else {
        Err(git_error(args, &output))
    }
}

fn git_error(args: &[&str], output: &Output) -> String {
    let stderr = String::from_utf8_lossy(&output.stderr);
    let detail = stderr.trim();
    if detail.is_empty() {
        format!("git {} failed ({}).", args.join(" "), output.status)
    } else {
        format!("git {} failed: {detail}", args.join(" "))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn path_search_lists_nested_folders_once_and_respects_git_ignores() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        assert_eq!(open(root, false).unwrap_err(), NOT_GIT_REPOSITORY);
        assert!(!root.join(".git").exists());
        open(root, true).unwrap();
        fs::create_dir_all(root.join("src/my folder")).unwrap();
        fs::create_dir(root.join("ignored")).unwrap();
        fs::write(root.join(".gitignore"), "ignored/\n").unwrap();
        for path in [
            "src/my folder/one.rs",
            "src/my folder/two.rs",
            "ignored/one.rs",
        ] {
            fs::write(root.join(path), "").unwrap();
        }

        assert_eq!(
            find_paths(root, "FOLDER").unwrap(),
            [
                "src/my folder/",
                "src/my folder/one.rs",
                "src/my folder/two.rs"
            ]
        );
        assert_eq!(
            find_paths(root, "src\\").unwrap(),
            [
                "src/",
                "src/my folder/",
                "src/my folder/one.rs",
                "src/my folder/two.rs"
            ]
        );
        assert!(find_paths(root, "ignored").unwrap().is_empty());
    }

    #[test]
    fn worktree_folder_and_prefixed_branch_are_separate() {
        let fixture = tempfile::tempdir().unwrap();
        let main = fixture.path().join("main");
        let directory = fixture.path().join("worktrees");
        fs::create_dir(&main).unwrap();
        let workspace = open(&main, true).unwrap();
        checked_git(
            &main,
            &[
                "-c",
                "user.name=Armetiq Test",
                "-c",
                "user.email=armetiq@example.invalid",
                "commit",
                "--allow-empty",
                "--no-gpg-sign",
                "-m",
                "Fixture",
            ],
        )
        .unwrap();

        let projects = Projects::new();
        create_worktree(
            &workspace, &directory, "login", "fix/auth", "team/", &projects,
        )
        .unwrap();
        create_worktree(&workspace, &directory, "docs", "", "team/", &projects).unwrap();
        create_worktree(&workspace, &directory, "", "", "team/", &projects).unwrap();

        let branch_at = |folder: &str| open(&directory.join(folder), true).unwrap().branch.unwrap();
        assert_eq!(branch_at("login"), "team/fix/auth");
        assert_eq!(branch_at("docs"), "team/docs");
        let generated = fs::read_dir(&directory)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .find(|folder| folder.starts_with("armetiq-"))
            .unwrap();
        assert_eq!(branch_at(&generated), format!("team/{generated}"));
        assert!(
            create_worktree(
                &workspace, &directory, "other", "fix/auth", "team/", &projects
            )
            .is_err()
        );
        assert!(!directory.join("other").exists());
        let login = canonical_directory(&directory.join("login")).unwrap();
        rename_worktree(&workspace, &login, "team/fix/auth", "team/fix/Auth").unwrap();
        assert_eq!(branch_at("login"), "team/fix/Auth");
    }

    #[test]
    fn restores_linked_checkout_without_falling_back_to_main() {
        let fixture = tempfile::tempdir().unwrap();
        let data = fixture.path().join("app-data");
        let main = fixture.path().join("main");
        fs::create_dir(&main).unwrap();
        let main_workspace = open(&main, true).unwrap();
        checked_git(
            &main,
            &[
                "-c",
                "user.name=Armetiq Test",
                "-c",
                "user.email=armetiq@example.invalid",
                "commit",
                "--allow-empty",
                "--no-gpg-sign",
                "-m",
                "Fixture",
            ],
        )
        .unwrap();
        let linked = main.join("linked");
        checked_git(&main, &["worktree", "add", "--detach", "linked"]).unwrap();
        assert!(restore(&data).unwrap().is_none());
        remember(&data, &main_workspace, Some("previous-session")).unwrap();
        remember(
            &data,
            &open(&linked, true).unwrap(),
            Some("selected-session"),
        )
        .unwrap();

        let (restored, session_id) = restore(&data).unwrap().unwrap();
        assert_eq!(session_id.as_deref(), Some("selected-session"));
        assert_eq!(restored.root, canonical_directory(&linked).unwrap());
        assert_eq!(restored.main_root, canonical_directory(&main).unwrap());
        assert!(restored.linked);
        assert_eq!(
            list_checkouts(&restored, &data)
                .unwrap()
                .into_iter()
                .map(|checkout| (checkout.root, checkout.branch))
                .collect::<Vec<_>>(),
            [
                (restored.main_root.clone(), main_workspace.branch),
                (restored.root.clone(), None)
            ]
        );
        assert_eq!(
            open_checkout(&restored.main_root, &restored.main_root)
                .unwrap()
                .root,
            restored.main_root
        );

        // Without its marker, this directory still resolves to the main repo in Git.
        fs::remove_file(linked.join(".git")).unwrap();
        assert!(restore(&data).is_err());
        assert!(!linked.join(".git").exists());
    }

    #[test]
    fn removes_external_detached_worktree_only_when_its_commit_is_kept() {
        let fixture = tempfile::tempdir().unwrap();
        let main = fixture.path().join("main");
        fs::create_dir(&main).unwrap();
        let workspace = open(&main, true).unwrap();
        let commit = |root: &Path| {
            let args = ["-c", "user.name=T", "-c", "user.email=t@example.invalid"];
            let args = [
                &args[..],
                &["commit", "--allow-empty", "--no-gpg-sign", "-m", "x"],
            ]
            .concat();
            checked_git(root, &args).unwrap();
        };
        commit(&main);
        let managed = fixture.path().join("managed");
        for name in ["kept", "lost"] {
            let path = fixture.path().join(name);
            checked_git(
                &main,
                &["worktree", "add", "--detach", path.to_str().unwrap()],
            )
            .unwrap();
        }
        commit(&fixture.path().join("lost"));

        let checkouts = list_checkouts(&workspace, &managed).unwrap();
        assert_eq!(checkouts.len(), 3);
        assert!(
            checkouts[1..]
                .iter()
                .all(|c| c.worktree_action == Some(WorktreeAction::Delete))
        );
        let remove = |name: &str| {
            let root = canonical_directory(&fixture.path().join(name)).unwrap();
            remove_worktree(
                &workspace,
                &managed,
                &root,
                WorktreeAction::Delete,
                false,
                &Projects::new(),
            )
        };
        assert!(remove("lost").is_err());
        assert!(matches!(remove("kept"), Ok(WorktreeRemoval::Removed)));
        assert!(!fixture.path().join("kept").exists());
    }
}
