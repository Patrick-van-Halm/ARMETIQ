use crate::{
    stack_git::{self, GitTarget},
    stack_target::{Runner, Target},
    workspace::Workspace,
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::{
    fs,
    io::{self, ErrorKind, Read},
    path::{Path, PathBuf},
    process::Output,
};
use uuid::Uuid;

#[path = "stack_worker.rs"]
mod worker;

pub(crate) use worker::prepare_worker;

const INSTRUCTION_LIMIT: usize = 64_000;
const STACK: &str = "stack.json";
const GROUP: &str = "group.json";

#[derive(Clone, Debug, Deserialize, Serialize)]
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
    let trust = data.join("ssh");
    let mut resolved: Vec<Member> = Vec::with_capacity(members.len());
    for member in members {
        let candidate = resolve(member, &trust).map_err(|e| {
            error(
                &format!("{} {}", target_label(&member.target), member.path),
                e,
            )
        })?;
        if resolved.iter().any(|prior| {
            same_host(&prior.target, &candidate.target)
                && same_path(&candidate.target, &prior.common, &candidate.common)
        }) {
            return Err(format!(
                "{} is already in the stack through another checkout.",
                candidate.path
            ));
        }
        resolved.push(candidate);
    }
    let stack = Stack {
        id: Uuid::new_v4().to_string(),
        name: name.into(),
        members: resolved,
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
    let dirs = match fs::read_dir(data.join("stacks")) {
        Ok(dirs) => dirs,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(vec![]),
        Err(err) => return Err(error("Could not list saved stacks", err)),
    };
    let mut stacks = Vec::new();
    for entry in dirs {
        let entry = entry.map_err(|e| error("Could not list saved stacks", e))?;
        if entry.file_name().to_str().is_some_and(crate::valid_id)
            && entry.path().join(STACK).is_file()
        {
            stacks.push(read::<Stack>(&entry.path().join(STACK))?);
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
    let (branch, members) = match group {
        Some(group) => (Some(group.branch), group.members),
        None => (None, stack.members),
    };
    Ok(Workspace {
        selected_path: root.into(),
        root: root.into(),
        main_root: main.into(),
        branch,
        initialized: false,
        linked: root != main,
        stack_name: Some(stack.name),
        stack_repos: members
            .iter()
            .map(|m| format!("{} · {}", target_label(&m.target), m.path))
            .collect(),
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

fn member_repos(members: Vec<Member>) -> Vec<(String, Target, String)> {
    members
        .into_iter()
        .map(|member| {
            let label = if member.label.is_empty() {
                Path::new(&member.path).file_name().map_or_else(
                    || member.path.clone(),
                    |name| name.to_string_lossy().into_owned(),
                )
            } else {
                member.label
            };
            (label, member.target, member.path)
        })
        .collect()
}

/// Each repository's unique folder name in the file tree and the root the file tools read.
pub fn member_roots(workspace: &Workspace) -> Result<Vec<(String, PathBuf)>, String> {
    let mut seen = std::collections::HashSet::new();
    repos(workspace)?
        .into_iter()
        .map(|(label, target, path)| {
            let root = match target {
                Target::Local => PathBuf::from(&path),
                Target::Wsl { distro } => PathBuf::from(format!(
                    r"\\wsl.localhost\{distro}{}",
                    path.replace('/', "\\")
                )),
                target @ Target::Ssh { .. } => {
                    crate::remote_server::ssh_member_root(target, &path)?
                }
            };
            // Paths split on `/`, and two repositories can share a folder name.
            let label = label.replace(['/', '\\'], "-");
            let mut name = label.clone();
            for n in 2.. {
                if seen.insert(name.clone()) {
                    break;
                }
                name = format!("{label} ({n})");
            }
            Ok((name, root))
        })
        .collect()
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

pub fn create_worktrees(
    data: &Path,
    workspace: &Workspace,
    name: &str,
    branch: &str,
    prefix: &str,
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
    let members = group.map_or(stack.members, |g| g.members);
    let members = members
        .iter()
        .map(|member| {
            resolve(member, &trust).map_err(|e| {
                error(
                    &format!("{} {}", target_label(&member.target), member.path),
                    e,
                )
            })
        })
        .collect::<Result<Vec<_>, _>>()?;
    let paths = members
        .iter()
        .enumerate()
        .map(|(index, m)| {
            destination(
                m,
                &format!("armetiq-{}-{name}-{}", &stack.id[..8], index + 1),
            )
        })
        .collect::<Result<Vec<_>, _>>()?;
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
        .map(|((runner, member), path)| {
            (
                runner as &dyn GitTarget,
                member.path.as_str(),
                path.as_str(),
            )
        })
        .collect();
    let group = Group {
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
    Ok(dir)
}

pub fn discovery_workspaces(
    workspace: &Workspace,
) -> Result<Vec<(String, Option<PathBuf>)>, String> {
    let (stack, group) = snapshot(&workspace.root, &workspace.main_root)?;
    let members = group.map_or(stack.members, |group| group.members);
    Ok(members
        .into_iter()
        .map(|member| {
            let label = format!("{} · {}", target_label(&member.target), member.path);
            let root = matches!(member.target, Target::Local).then(|| PathBuf::from(member.path));
            (label, root)
        })
        .collect())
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

pub fn skill_scopes(data: &Path) -> Result<Vec<crate::tool_settings::Scope>, String> {
    Ok(list(data)?
        .into_iter()
        .flat_map(|stack| {
            stack
                .members
                .into_iter()
                .enumerate()
                .map(move |(index, member)| crate::tool_settings::Scope {
                    id: crate::tool_settings::stack_scope(&stack.id, index),
                    label: format!(
                        "{} · {} ({})",
                        stack.name,
                        member.path,
                        target_label(&member.target)
                    ),
                    current: false,
                })
        })
        .collect())
}

pub fn worker_skill_scopes(main: &Path, manifest: &Path) -> Result<Vec<String>, String> {
    let stack: Stack = read(&main.join(STACK))?;
    if manifest.file_name().is_some_and(|name| name == GROUP) {
        let group: Group = read(manifest)?;
        if group.members.len() != stack.members.len()
            || group
                .members
                .iter()
                .zip(&stack.members)
                .any(|(group, main)| group.common != main.common)
        {
            return Err("Stack worktree members do not match the original stack.".into());
        }
    }
    Ok((0..stack.members.len())
        .map(|index| crate::tool_settings::stack_scope(&stack.id, index))
        .collect())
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
    let contents = if matches!(member.target, Target::Local) {
        let path = Path::new(&member.path).join("AGENTS.md");
        match fs::symlink_metadata(&path) {
            Ok(meta) if meta.is_file() => (),
            Ok(_) => return Err("Root AGENTS.md is not a regular file.".into()),
            Err(err) if err.kind() == ErrorKind::NotFound => return Ok(String::new()),
            Err(err) => return Err(error("Could not inspect AGENTS.md", err)),
        }
        let mut contents = Vec::new();
        fs::File::open(path)
            .and_then(|file| {
                file.take((INSTRUCTION_LIMIT + 1) as u64)
                    .read_to_end(&mut contents)
            })
            .map_err(|e| error("Could not read AGENTS.md", e))?;
        contents
    } else {
        let path = format!("{}/AGENTS.md", member.path.trim_end_matches('/'));
        if !runner.path_exists(&path)? {
            return Ok(String::new());
        }
        let output = runner.run(
            Some(&member.path),
            &[
                "sh",
                "-c",
                "test -f AGENTS.md && test ! -L AGENTS.md && exec head -c 64001 -- AGENTS.md",
            ],
        )?;
        if !output.status.success() {
            return Err("Could not read a regular root AGENTS.md on this target.".into());
        }
        output.stdout
    };
    if contents.len() > INSTRUCTION_LIMIT {
        return Err("Root AGENTS.md is larger than 64,000 bytes.".into());
    }
    String::from_utf8(contents).map_err(|_| "Root AGENTS.md must be UTF-8.".into())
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
        Action::Checkout if matches!(member.target, Target::Local) => Ok((member.path, false)),
        Action::Checkout => Err("Choose a local stack checkout.".into()),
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
