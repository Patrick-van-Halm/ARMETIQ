use crate::{
    stack_git::{self, GitTarget},
    stack_target::{Runner, Target},
    workspace::Workspace,
    worktree_lifecycle::{Lifecycle, Projects},
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::{
    fs,
    io::{self, ErrorKind, Read},
    path::{Path, PathBuf},
    process::Output,
};
use uuid::Uuid;

#[path = "stack_group_manage.rs"]
mod group_manage;

pub(crate) use group_manage::GroupManagement;

#[path = "stack_membership.rs"]
pub(crate) mod membership;

#[cfg(test)]
#[path = "stack_group_tests.rs"]
mod group_tests;

#[path = "stack_worker.rs"]
mod worker;

pub(crate) use worker::prepare_worker;

#[path = "stack_skills.rs"]
mod skills;
pub(crate) use skills::project_skill_paths;

const INSTRUCTION_LIMIT: usize = 64_000;
const STACK: &str = "stack.json";
pub(crate) const ARCHIVED: &str = ".archived";
const GROUP: &str = "group.json";

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Member {
    path: String,
    target: Target,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    common: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    label: String,
}

#[derive(Deserialize, Serialize)]
pub struct Stack {
    pub(crate) id: String,
    name: String,
    members: Vec<Member>,
}

#[derive(Deserialize, Serialize)]
struct Group {
    branch: String,
    // Existing folders retain the stack positions used to name them at creation.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    slots: Vec<usize>,
    members: Vec<Member>,
}

fn error(action: &str, cause: impl std::fmt::Display) -> String {
    format!("{action}: {cause}")
}

fn read<T: DeserializeOwned>(file: &Path) -> Result<T, String> {
    let bytes = fs::read(file).map_err(|e| error("Could not open saved stack data", e))?;
    serde_json::from_slice(&bytes).map_err(|e| error("Invalid saved stack data", e))
}

fn write<T: Serialize>(dir: &Path, file: &str, value: &T) -> Result<(), String> {
    let mut temp = tempfile::NamedTempFile::new_in(dir)
        .map_err(|e| error("Could not prepare stack data", e))?;
    serde_json::to_writer(temp.as_file_mut(), value)
        .map_err(|e| error("Could not encode stack data", e))?;
    temp.persist_noclobber(dir.join(file))
        .map_err(|e| error("Could not save stack data", e))?;
    Ok(())
}

fn root(data: &Path, id: &str) -> Result<PathBuf, String> {
    if !crate::valid_id(id) {
        return Err("Invalid stack ID.".into());
    }
    Ok(data.join("stacks").join(id))
}

pub fn target_label(target: &Target) -> String {
    match target {
        Target::Local => "Local".into(),
        Target::Wsl { distro } => format!("WSL: {distro}"),
        Target::Ssh {
            host, port, user, ..
        } => format!("SSH: {user}@{host}:{port}"),
    }
}

fn text(output: Output) -> Result<String, String> {
    if !output.status.success() {
        let message = String::from_utf8_lossy(&output.stderr);
        return Err(if message.trim().is_empty() {
            format!("Target command failed ({})", output.status)
        } else {
            message.trim().chars().take(1800).collect()
        });
    }
    String::from_utf8(output.stdout).map_err(|_| "Target returned non-UTF-8 output.".into())
}

fn resolve(member: &Member, trust: &Path) -> Result<Member, String> {
    let path = member.path.as_str();
    let local = matches!(member.target, Target::Local);
    if path.len() > 4096
        || path.contains('\0')
        || if local {
            !Path::new(path).is_absolute()
        } else {
            !path.starts_with('/')
        }
    {
        return Err("Choose an absolute repository folder.".into());
    }
    let runner = Runner {
        target: &member.target,
        trust_dir: trust,
    };
    let args = [
        "rev-parse",
        "--is-inside-work-tree",
        "--show-prefix",
        "--path-format=absolute",
        "--show-toplevel",
        "--git-common-dir",
    ];
    let (path, output) = if local {
        let p = fs::canonicalize(path).map_err(|e| error("Could not open repository", e))?;
        #[cfg(windows)]
        let p = {
            let s = p.to_str().ok_or("Invalid repository path.")?;
            if let Some(unc) = s.strip_prefix(r"\\?\UNC\") {
                format!(r"\\{unc}")
            } else {
                s.strip_prefix(r"\\?\").unwrap_or(s).to_owned()
            }
        };
        #[cfg(not(windows))]
        let p = p.to_str().ok_or("Invalid repository path.")?.to_owned();
        let output = text(runner.git(&p, &args)?)?;
        (p, output)
    } else {
        let output = text(runner.remote_git_with_pwd(path, &args)?)?;
        let (path, fields) = output
            .split_once('\n')
            .ok_or("Target did not resolve the repository folder.")?;
        (path.to_owned(), fields.to_owned())
    };
    let mut fields = output
        .strip_suffix('\n')
        .ok_or("Git returned incomplete checkout information.")?
        .split('\n');
    if fields.next() != Some("true") || fields.next() != Some("") {
        return Err("Choose the root of an existing Git checkout.".into());
    }
    let top = fields
        .next()
        .filter(|s| !s.is_empty())
        .ok_or("Git did not return a checkout root.")?;
    let common = fields
        .next()
        .filter(|s| !s.is_empty())
        .ok_or("Git did not return a repository identity.")?;
    if fields.next().is_some() || !same_path(&member.target, top, &path) {
        return Err("Git reported a different or unsupported checkout path.".into());
    }
    if !member.common.is_empty() && !same_path(&member.target, common, &member.common) {
        return Err("The checkout no longer belongs to the saved repository.".into());
    }
    Ok(Member {
        path: top.to_owned(),
        common: common.to_owned(),
        target: member.target.clone(),
        label: if member.label.is_empty() {
            top.rsplit(['/', '\\'])
                .find(|part| !part.is_empty())
                .unwrap_or(top)
                .to_owned()
        } else {
            member.label.clone()
        },
    })
}

fn same_path(target: &Target, left: &str, right: &str) -> bool {
    if cfg!(windows) && matches!(target, Target::Local) {
        left.replace('\\', "/")
            .eq_ignore_ascii_case(&right.replace('\\', "/"))
    } else {
        left == right
    }
}

fn same_host(left: &Target, right: &Target) -> bool {
    match (left, right) {
        (Target::Local, Target::Local) => true,
        (Target::Wsl { distro: a }, Target::Wsl { distro: b }) => a.eq_ignore_ascii_case(b),
        (
            Target::Ssh {
                host: a, port: ap, ..
            },
            Target::Ssh {
                host: b, port: bp, ..
            },
        ) => ap == bp && a.eq_ignore_ascii_case(b),
        _ => false,
    }
}

pub fn save(data: &Path, name: &str, members: &[Member]) -> Result<Stack, String> {
    let name = name.trim();
    if name.is_empty()
        || name.chars().count() > 80
        || name.chars().any(char::is_control)
        || !(2..=20).contains(&members.len())
    {
        return Err("Enter a stack name and choose 2 to 20 repositories.".into());
    }
    let stack = Stack {
        id: Uuid::new_v4().to_string(),
        name: name.into(),
        members: membership::resolve_members(data, members.iter())?,
    };
    let dir = root(data, &stack.id)?;
    fs::create_dir_all(dir.parent().expect("stack storage parent"))
        .and_then(|()| fs::create_dir(&dir))
        .map_err(|e| error("Could not create stack storage", e))?;
    if let Err(err) = write(&dir, STACK, &stack) {
        let _ = fs::remove_dir(&dir);
        return Err(err);
    }
    Ok(stack)
}

pub fn list(data: &Path) -> Result<Vec<Stack>, String> {
    list_by_archive(data, false)
}

pub(crate) fn list_by_archive(data: &Path, archived: bool) -> Result<Vec<Stack>, String> {
    let dirs = match fs::read_dir(data.join("stacks")) {
        Ok(dirs) => dirs,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(vec![]),
        Err(err) => return Err(error("Could not list saved stacks", err)),
    };
    let mut stacks = Vec::new();
    for entry in dirs {
        let entry = entry.map_err(|e| error("Could not list saved stacks", e))?;
        let dir = entry.path();
        if entry.file_name().to_str().is_some_and(crate::valid_id)
            && dir.join(STACK).is_file()
            && dir.join(ARCHIVED).is_file() == archived
        {
            stacks.push(read::<Stack>(&dir.join(STACK))?);
        }
    }
    stacks.sort_by_key(|stack| stack.name.to_lowercase());
    Ok(stacks)
}

pub fn is_stack(data: &Path, main: &Path) -> bool {
    main.parent() == Some(data.join("stacks").as_path())
        && main
            .file_name()
            .and_then(|s| s.to_str())
            .is_some_and(crate::valid_id)
}

pub fn open(data: &Path, id: &str) -> Result<Workspace, String> {
    let dir = root(data, id)?;
    if dir.join(ARCHIVED).is_file() {
        return Err("Restore this stack from Manage saved stacks before opening it.".into());
    }
    checkout(&dir, &dir)
}

fn snapshot(root: &Path, main: &Path) -> Result<(Stack, Option<Group>), String> {
    let stack: Stack = read(&main.join(STACK))?;
    if !crate::valid_id(&stack.id) || main.file_name().and_then(|s| s.to_str()) != Some(&stack.id) {
        return Err("Saved stack has an invalid identity.".into());
    }
    let group = if root == main {
        None
    } else {
        if root.parent() != Some(main.join("groups").as_path()) {
            return Err("This worktree group does not belong to the stack.".into());
        }
        Some(read(&root.join(GROUP))?)
    };
    Ok((stack, group))
}

pub fn checkout(root: &Path, main: &Path) -> Result<Workspace, String> {
    let (stack, group) = snapshot(root, main)?;
    checkout_workspace(root, main, &stack, group)
}

fn checkout_workspace(
    root: &Path,
    main: &Path,
    stack: &Stack,
    group: Option<Group>,
) -> Result<Workspace, String> {
    let branch = group.as_ref().map(|group| group.branch.clone());
    let members = group
        .as_ref()
        .map_or(&stack.members, |group| &group.members);
    Ok(Workspace {
        selected_path: root.into(),
        root: root.into(),
        main_root: main.into(),
        branch,
        initialized: false,
        linked: root != main,
        nested: false,
        stack_name: Some(stack.name.clone()),
        stack_repos: members
            .iter()
            .map(|m| format!("{} · {}", target_label(&m.target), m.path))
            .collect(),
        stack_members: group_manage::workspace_members(stack, members)?,
    })
}

/// Label, target, and path of each repository in the selected stack checkout.
pub fn repos(workspace: &Workspace) -> Result<Vec<(String, Target, String)>, String> {
    let (stack, group) = snapshot(&workspace.root, &workspace.main_root)?;
    Ok(member_repos(
        group.map_or(stack.members, |group| group.members),
    ))
}

/// Read the same checkout manifest the stack coordinator uses for this session.
pub(crate) fn manifest_repos(
    checkout: &Path,
    manifest: &Path,
) -> Result<Vec<(String, Target, String)>, String> {
    // The host canonicalizes the manifest (`\\?\` on Windows); the session cwd is not.
    let canonical = fs::canonicalize(checkout).map_err(|e| error("Could not open checkout", e))?;
    let main = if manifest == canonical.join(STACK) {
        checkout
    } else if manifest == canonical.join(GROUP) {
        checkout
            .parent()
            .and_then(Path::parent)
            .ok_or("Invalid stack worktree checkout.")?
    } else {
        return Err("The stack manifest does not belong to this session checkout.".into());
    };
    let (stack, group) = snapshot(checkout, main)?;
    Ok(member_repos(
        group.map_or(stack.members, |group| group.members),
    ))
}

fn member_label(member: &Member) -> String {
    if member.label.is_empty() {
        Path::new(&member.path).file_name().map_or_else(
            || member.path.clone(),
            |name| name.to_string_lossy().into_owned(),
        )
    } else {
        member.label.clone()
    }
}

fn member_repos(members: Vec<Member>) -> Vec<(String, Target, String)> {
    members
        .into_iter()
        .map(|member| (member_label(&member), member.target, member.path))
        .collect()
}

fn file_members(workspace: &Workspace) -> Result<Vec<(String, Member)>, String> {
    let (stack, group) = snapshot(&workspace.root, &workspace.main_root)?;
    Ok(named_file_members(
        group.map_or(stack.members, |group| group.members),
    ))
}

fn named_file_members(members: Vec<Member>) -> Vec<(String, Member)> {
    let mut seen = std::collections::HashSet::new();
    members
        .into_iter()
        .map(|member| {
            // Paths split on `/`, and two repositories can share a folder name.
            let label = member_label(&member).replace(['/', '\\'], "-");
            let mut name = label.clone();
            for n in 2.. {
                if seen.insert(name.clone()) {
                    break;
                }
                name = format!("{label} ({n})");
            }
            (name, member)
        })
        .collect()
}

pub(crate) fn checkout_member_roots(root: &Path, main: &Path) -> Result<Vec<PathBuf>, String> {
    let (stack, group) = snapshot(root, main)?;
    group
        .map_or(stack.members, |group| group.members)
        .iter()
        .map(|member| virtual_member_root(&member.target, &member.path))
        .collect()
}

/// Repositories ordered as in the checkout, with unique names in the file tree.
pub(crate) fn file_repos(workspace: &Workspace) -> Result<Vec<(String, Target, String)>, String> {
    Ok(file_members(workspace)?
        .into_iter()
        .map(|(label, member)| (label, member.target, member.path))
        .collect())
}

pub(crate) fn virtual_member_root(target: &Target, path: &str) -> Result<PathBuf, String> {
    Ok(match target {
        Target::Local => PathBuf::from(path),
        Target::Wsl { distro } => PathBuf::from(format!(
            r"\\wsl.localhost\{distro}{}",
            path.replace('/', "\\")
        )),
        Target::Ssh { .. } => {
            crate::remote_server::ssh_workspace::member_virtual_root(target, path)?
        }
    })
}

fn member_project_root(member: &Member) -> Result<PathBuf, String> {
    let path = virtual_member_root(&member.target, &member.path)?;
    Ok(if matches!(member.target, Target::Local) {
        fs::canonicalize(&path).unwrap_or(path)
    } else {
        path
    })
}

fn file_root(member: Member) -> Result<PathBuf, String> {
    if matches!(member.target, Target::Ssh { .. }) {
        crate::remote_server::ssh_member_root(member.target, &member.path)
    } else {
        virtual_member_root(&member.target, &member.path)
    }
}

/// Each repository's unique folder name in the file tree and the root the file tools read.
pub fn member_roots(workspace: &Workspace) -> Result<Vec<(String, PathBuf)>, String> {
    file_members(workspace)?
        .into_iter()
        .map(|(label, member)| Ok((label, file_root(member)?)))
        .collect()
}

pub(crate) fn validated_file_root(
    workspace: &Workspace,
    label: &str,
    trust: &Path,
) -> Result<PathBuf, String> {
    let (_, member) = file_members(workspace)?
        .into_iter()
        .find(|(name, _)| name == label)
        .ok_or("The stack repository is no longer available.")?;
    if matches!(member.target, Target::Ssh { .. }) {
        return Err("The file tree cannot change files on an SSH host.".into());
    }
    file_root(resolve(&member, trust)?)
}

pub fn checkouts(workspace: &Workspace) -> Result<Vec<(PathBuf, Option<String>)>, String> {
    let mut items = vec![(workspace.main_root.clone(), None)];
    let dirs = match fs::read_dir(workspace.main_root.join("groups")) {
        Ok(dirs) => dirs,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(items),
        Err(err) => return Err(error("Could not list stack worktrees", err)),
    };
    for dir in dirs {
        let dir = dir
            .map_err(|e| error("Could not list stack worktrees", e))?
            .path();
        let file = dir.join(GROUP);
        if file.is_file() {
            let group: Group = read(&file)?;
            items.push((dir, Some(group.branch)));
        }
    }
    items[1..].sort_by(|a, b| a.0.cmp(&b.0));
    Ok(items)
}

fn group_destination(
    stack_id: &str,
    name: &str,
    index: usize,
    member: &Member,
) -> Result<String, String> {
    destination(
        member,
        &format!("armetiq-{}-{name}-{}", &stack_id[..8], index + 1),
    )
}

fn destination(member: &Member, suffix: &str) -> Result<String, String> {
    if matches!(member.target, Target::Local) {
        return Path::new(&member.path)
            .parent()
            .and_then(|p| p.join(suffix).to_str().map(str::to_owned))
            .ok_or("The local checkout needs a parent folder for its worktree.".into());
    }
    let (parent, _) = member
        .path
        .rsplit_once('/')
        .filter(|(_, leaf)| !leaf.is_empty())
        .ok_or("The remote checkout needs a parent folder for its worktree.")?;
    Ok(format!("{parent}/{suffix}"))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorktreeSelection {
    checkout: PathBuf,
    members: Vec<WorktreeMemberSelection>,
}

#[derive(Deserialize)]
struct WorktreeMemberSelection {
    index: usize,
    base: String,
}

pub fn create_worktrees(
    data: &Path,
    workspace: &Workspace,
    name: &str,
    branch: &str,
    prefix: &str,
    selection: Option<WorktreeSelection>,
    projects: &Projects,
) -> Result<PathBuf, String> {
    let (stack, group) = snapshot(&workspace.root, &workspace.main_root)?;
    let name = name.trim();
    let generated = Uuid::new_v4().simple().to_string();
    let name = if name.is_empty() {
        &generated[..12]
    } else {
        name
    };
    let reserved = matches!(
        name.to_ascii_uppercase().as_str(),
        "CON" | "PRN" | "AUX" | "NUL"
    ) || (name.len() == 4
        && matches!(
            &name.as_bytes()[..3].to_ascii_uppercase()[..],
            b"COM" | b"LPT"
        )
        && name.as_bytes()[3].is_ascii_digit());
    if name.len() > 48
        || !name.as_bytes()[0].is_ascii_alphanumeric()
        || !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        || reserved
    {
        return Err("Use up to 48 letters, numbers, dashes, or underscores for the worktree name. Avoid Windows device names.".into());
    }
    let branch = format!(
        "{}{}",
        prefix.trim(),
        if branch.trim().is_empty() {
            name
        } else {
            branch.trim()
        }
    );
    if branch.len() > 255 {
        return Err("Enter a branch name of at most 255 bytes, including the prefix.".into());
    }
    let trust = data.join("ssh");
    let available = group
        .as_ref()
        .map_or(stack.members.as_slice(), |g| &g.members);
    let indices = member_indices(&stack, available)?;
    let mut choices = if let Some(selection) = selection {
        if workspace.root != selection.checkout {
            return Err("The stack checkout has changed. Open New worktree again.".into());
        }
        selection.members
    } else {
        (0..available.len())
            .map(|index| WorktreeMemberSelection {
                index,
                base: String::new(),
            })
            .collect()
    };
    choices.sort_by_key(|choice| choice.index);
    if choices.is_empty()
        || choices.len() > available.len()
        || choices
            .windows(2)
            .any(|pair| pair[0].index == pair[1].index)
    {
        return Err("Choose one or more different repositories in this stack.".into());
    }
    let mut members = Vec::new();
    let mut paths = Vec::new();
    for choice in &choices {
        let member = available
            .get(choice.index)
            .ok_or("Selected repository is not in this checkout.")?;
        let base = choice.base.trim();
        if base.len() > 255 || base.chars().any(char::is_control) {
            return Err(format!(
                "Enter a base of at most 255 bytes for {}.",
                member.label
            ));
        }
        let resolved = resolve(member, &trust).map_err(|e| {
            error(
                &format!("{} {}", target_label(&member.target), member.path),
                e,
            )
        })?;
        let original = indices[choice.index];
        paths.push(group_destination(
            &stack.id,
            name,
            original,
            &stack.members[original],
        )?);
        members.push(resolved);
    }
    let parent = workspace.main_root.join("groups");
    let dir = parent.join(name);
    fs::create_dir_all(&parent)
        .and_then(|()| fs::create_dir(&dir))
        .map_err(|e| error("Could not reserve this stack worktree name", e))?;
    let runners: Vec<_> = members
        .iter()
        .map(|m| Runner {
            target: &m.target,
            trust_dir: &trust,
        })
        .collect();
    let targets: Vec<_> = runners
        .iter()
        .zip(&members)
        .zip(&paths)
        .zip(&choices)
        .map(|(((runner, member), path), choice)| stack_git::Creation {
            target: runner,
            source: &member.path,
            destination: path,
            base: choice.base.trim(),
        })
        .collect();
    let group = Group {
        slots: Vec::new(),
        branch: branch.clone(),
        members: members
            .iter()
            .zip(&paths)
            .map(|(member, path)| Member {
                path: path.clone(),
                ..member.clone()
            })
            .collect(),
    };
    if let Err(err) = stack_git::create_group(&targets, &branch, || write(&dir, GROUP, &group)) {
        let _ = fs::remove_dir(&dir);
        let labels = members
            .iter()
            .zip(&paths)
            .map(|(member, path)| format!("{}: {path}", target_label(&member.target)))
            .collect::<Vec<_>>()
            .join("\n");
        return Err(format!("{err}\nStack destinations:\n{labels}"));
    }
    for ((runner, path), choice) in runners.iter().zip(&paths).zip(&choices) {
        let source = &stack.members[indices[choice.index]];
        let main = member_project_root(source)?;
        let root = virtual_member_root(runner.target, path)?;
        let lifecycle = Lifecycle::new(projects, &main, Some(runner));
        let result = (|| {
            if lifecycle.copies_ignored_paths() {
                resolve(source, &trust)?;
            }
            lifecycle.after_create(&root)
        })();
        result.map_err(|error| {
            format!(
                "Worktree group created and kept at {}. Setup failed in {path}: {error}",
                dir.display()
            )
        })?;
    }
    Ok(dir)
}

/// The folder scanned for a member's MCP configs. Approvals bind to this path, so a stack
/// worker's config, the settings list and a single workspace on the checkout all agree.
fn mcp_root(member: &Member, trust: &Path) -> Option<PathBuf> {
    match &member.target {
        Target::Local => fs::canonicalize(resolve(member, trust).ok()?.path).ok(),
        Target::Wsl { distro } => fs::canonicalize(format!(
            r"\\wsl.localhost\{distro}{}",
            member.path.replace('/', "\\")
        ))
        .ok(),
        // The same path a single SSH workspace on this checkout uses.
        Target::Ssh { .. } => {
            crate::remote_server::ssh_member_root(member.target.clone(), &member.path).ok()
        }
    }
}

/// Each member's repo name and the folder to scan for its MCP configs.
pub fn mcp_members(
    workspace: &Workspace,
    trust: &Path,
) -> Result<Vec<(String, Option<PathBuf>)>, String> {
    let (stack, group) = snapshot(&workspace.root, &workspace.main_root)?;
    let members = group.map_or(stack.members, |group| group.members);
    Ok(members
        .iter()
        .map(|member| {
            let name = if member.label.is_empty() {
                member
                    .path
                    .rsplit(['/', '\\'])
                    .find(|p| !p.is_empty())
                    .unwrap_or(&member.path)
            } else {
                &member.label
            };
            (
                format!("{name} ({})", target_label(&member.target)),
                mcp_root(member, trust),
            )
        })
        .collect())
}

pub(crate) fn remote_member(member: &Member) -> bool {
    !matches!(member.target, Target::Local)
}

fn skill_scope(stack: &Stack, index: usize) -> crate::tool_settings::Scope {
    let member = &stack.members[index];
    let inherits = virtual_member_root(&member.target, &member.path)
        .ok()
        .map(|root| {
            let root = match member.target {
                Target::Local => fs::canonicalize(&root).unwrap_or(root),
                Target::Wsl { .. } if cfg!(windows) => {
                    // Standalone workspace paths are stored in canonical UNC form.
                    PathBuf::from(format!(
                        r"\\?\UNC\{}",
                        root.display().to_string().trim_start_matches('\\')
                    ))
                }
                _ => root,
            };
            crate::tool_settings::local_scope(&root)
        });
    crate::tool_settings::Scope {
        id: crate::tool_settings::stack_scope(&stack.id, index),
        label: format!(
            "{} · {} ({})",
            stack.name,
            member.path,
            target_label(&member.target)
        ),
        current: false,
        inherits,
    }
}

pub fn skill_scopes(data: &Path) -> Result<Vec<crate::tool_settings::Scope>, String> {
    Ok(list(data)?
        .iter()
        .flat_map(|stack| (0..stack.members.len()).map(|index| skill_scope(stack, index)))
        .collect())
}

pub(crate) fn worker_skill_repos(
    main: &Path,
    manifest: &Path,
) -> Result<Vec<(crate::tool_settings::Scope, Member)>, String> {
    let stack: Stack = read(&main.join(STACK))?;
    let (indices, members) = if manifest.file_name().is_some_and(|name| name == GROUP) {
        let group: Group = read(manifest)?;
        (member_indices(&stack, &group.members)?, group.members)
    } else {
        ((0..stack.members.len()).collect(), stack.members.clone())
    };
    Ok(indices
        .into_iter()
        .zip(members)
        .map(|(index, member)| (skill_scope(&stack, index), member))
        .collect())
}

fn worker_skill_scopes(main: &Path, manifest: &Path) -> Result<Vec<String>, String> {
    Ok(worker_skill_repos(main, manifest)?
        .into_iter()
        .map(|(scope, _)| scope.id)
        .collect())
}

pub(crate) fn current_skill_scopes(workspace: &Workspace) -> Result<Vec<String>, String> {
    worker_skill_scopes(&workspace.main_root, &manifest(workspace))
}

fn member_indices(stack: &Stack, members: &[Member]) -> Result<Vec<usize>, String> {
    let mut indices = Vec::new();
    for member in members {
        let index = stack
            .members
            .iter()
            .position(|main| {
                !member.common.is_empty()
                    && member.target == main.target
                    && same_path(&member.target, &member.common, &main.common)
            })
            .ok_or("Stack worktree members do not match the original stack.")?;
        if indices.contains(&index) {
            return Err("A stack worktree contains the same repository more than once.".into());
        }
        indices.push(index);
    }
    if indices.is_empty() {
        return Err("The stack worktree does not contain any repositories.".into());
    }
    Ok(indices)
}

pub fn manifest(workspace: &Workspace) -> PathBuf {
    workspace
        .root
        .join(if workspace.linked { GROUP } else { STACK })
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Action {
    Instructions,
    NestedMembers,
    Checkout,
    Search,
}

#[derive(Deserialize)]
struct ToolRequest {
    member: Member,
    action: Action,
    patterns: Option<Vec<String>>,
    members: Option<Vec<Member>>,
}

fn instructions(member: &Member, runner: &Runner<'_>) -> Result<String, String> {
    for name in [
        "AGENTS.override.md",
        "AGENTS.md",
        "AGENTS.MD",
        "CLAUDE.md",
        "CLAUDE.MD",
    ] {
        let contents = if matches!(member.target, Target::Local) {
            let path = Path::new(&member.path).join(name);
            match fs::symlink_metadata(&path) {
                Ok(meta) if meta.is_file() => (),
                Ok(_) => return Err(format!("Root {name} is not a regular file.")),
                Err(err) if err.kind() == io::ErrorKind::NotFound => continue,
                Err(err) => return Err(error(&format!("Could not inspect {name}"), err)),
            }
            let mut contents = Vec::new();
            fs::File::open(path)
                .and_then(|file| {
                    file.take((INSTRUCTION_LIMIT + 1) as u64)
                        .read_to_end(&mut contents)
                })
                .map_err(|err| error(&format!("Could not read {name}"), err))?;
            contents
        } else {
            let path = format!("{}/{name}", member.path.trim_end_matches('/'));
            if !runner.path_exists(&path)? {
                continue;
            }
            let output = runner.run(
                Some(&member.path),
                &[
                    "sh",
                    "-c",
                    r#"test -f "$1" && test ! -L "$1" && exec head -c 64001 -- "$1""#,
                    "sh",
                    name,
                ],
            )?;
            if !output.status.success() {
                return Err(format!(
                    "Could not read a regular root {name} on this target."
                ));
            }
            output.stdout
        };
        if contents.len() > INSTRUCTION_LIMIT {
            return Err(format!("Root {name} is larger than 64,000 bytes."));
        }
        let text =
            String::from_utf8(contents).map_err(|_| format!("Root {name} must be UTF-8."))?;
        return Ok(if text.trim().is_empty() {
            String::new()
        } else {
            format!("{name}:\n{text}")
        });
    }
    Ok(String::new())
}

fn tool(request: ToolRequest, trust: &Path) -> Result<(String, bool), String> {
    let member = resolve(&request.member, trust)?;
    let runner = Runner {
        target: &member.target,
        trust_dir: trust,
    };
    match request.action {
        Action::Instructions => Ok((instructions(&member, &runner)?, false)),
        Action::NestedMembers => {
            let members = request.members.ok_or("Missing stack members.")?;
            let source = members
                .iter()
                .position(|entry| {
                    entry.target == request.member.target
                        && same_path(&entry.target, &entry.path, &request.member.path)
                })
                .ok_or("Worker checkout is not in this stack.")?;
            let nested = crate::code_graph::nested_members(member_repos(members), source, trust)?;
            Ok((
                serde_json::to_string(&nested).map_err(|e| e.to_string())?,
                false,
            ))
        }
        Action::Search => crate::stack_search::search(&runner, &member.path, request.patterns),
        Action::Checkout => Ok((member.path, false)),
    }
}

pub fn dispatch_helper() -> bool {
    let mut args = std::env::args_os().skip(1);
    let Some(flag) = args.next().filter(|_| args.next().is_none()) else {
        return false;
    };
    match flag.to_str() {
        Some("--stack-tool") => run_helper(),
        Some("--stack-worker") => worker::run_worker(),
        _ => return false,
    }
    true
}

fn run_helper() {
    let response = (|| {
        let trust = std::env::var_os("ARMETIQ_STACK_TRUST_DIR")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .ok_or("Stack SSH trust directory is unavailable.")?;
        let mut input = Vec::new();
        io::stdin()
            .lock()
            .take(65_537)
            .read_to_end(&mut input)
            .map_err(|e| error("Could not read stack request", e))?;
        if input.len() > 65_536 {
            return Err("Stack request is too large.".into());
        }
        let request = serde_json::from_slice(&input).map_err(|_| "Invalid stack request.")?;
        tool(request, &trust)
    })();
    let (text, is_error) = response.unwrap_or_else(|error| (error, true));
    println!("{}", serde_json::json!({"text": text, "isError": is_error}));
}
