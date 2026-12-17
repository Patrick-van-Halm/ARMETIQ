use std::{
    fs,
    hash::{DefaultHasher, Hash, Hasher},
    io::Read,
    path::{Component, Path, PathBuf},
    time::SystemTime,
};

use serde::Serialize;
use tauri::{AppHandle, State};

use crate::{Host, run_blocking, stack_target::Target, workspace::Workspace};

mod git_changes;
pub mod media;
mod mutations;
mod search;
mod shell_actions;
mod stack_files;
mod stack_status;
mod state;

const PREVIEW_LIMIT: u64 = 512 * 1024;

#[derive(Serialize)]
pub struct Entry {
    name: String,
    dir: bool,
    /// A stack repository shown as a top-level folder.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    project: bool,
    #[serde(rename = "readOnly", skip_serializing_if = "std::ops::Not::not")]
    read_only: bool,
}

#[derive(Serialize)]
pub struct FilePreview {
    /// None when the file looks binary.
    text: Option<String>,
    size: u64,
    truncated: bool,
    /// The whole file is valid UTF-8 text at a path that supports saving.
    editable: bool,
    /// The MIME type of an image, audio, video or PDF the webview can show.
    #[serde(skip_serializing_if = "Option::is_none")]
    media: Option<&'static str>,
    /// A change token when the displayed text doesn't represent the full file.
    #[serde(skip_serializing_if = "Option::is_none")]
    revision: Option<String>,
}

/// Resolves a workspace-relative path and refuses anything outside the root.
fn resolve(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let relative = Path::new(relative);
    if relative
        .components()
        .any(|part| !matches!(part, Component::Normal(_) | Component::CurDir))
    {
        return Err("Only paths inside the workspace can be opened.".into());
    }
    let root = root
        .canonicalize()
        .map_err(|err| format!("Could not open the workspace folder: {err}"))?;
    let target = root
        .join(relative)
        .canonicalize()
        .map_err(|err| format!("Could not open {}: {err}", relative.display()))?;
    if !target.starts_with(&root) {
        return Err("Only paths inside the workspace can be opened.".into());
    }
    Ok(target)
}

fn list(root: &Path, relative: &str) -> Result<Vec<Entry>, String> {
    let mut entries: Vec<Entry> = if crate::remote_server::ssh_location(root).is_some() {
        crate::remote_server::ssh_list_dir(root, relative)?
            .into_iter()
            .map(|(name, dir)| Entry {
                name,
                dir,
                project: false,
                read_only: false,
            })
            .collect()
    } else {
        local_entries(&resolve(root, relative)?)?
    };
    sort_entries(&mut entries);
    Ok(entries)
}

fn sort_entries(entries: &mut [Entry]) {
    entries.sort_by(|a, b| {
        b.dir
            .cmp(&a.dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
}

fn local_entries(dir: &Path) -> Result<Vec<Entry>, String> {
    let entries = fs::read_dir(dir)
        .map_err(|err| format!("Could not read this folder: {err}"))?
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            (name != ".git").then(|| Entry {
                dir: entry.path().is_dir(),
                name,
                project: false,
                read_only: false,
            })
        })
        .collect();
    Ok(entries)
}

fn preview(root: &Path, relative: &str) -> Result<FilePreview, String> {
    let (bytes, size, modified) = read_prefix_with_modified(root, relative, PREVIEW_LIMIT)?;
    let mime = media::mime(&bytes).filter(|_| size <= media::LIMIT);
    let revision = (mime.is_some()
        || size > PREVIEW_LIMIT
        || is_binary(&bytes)
        || std::str::from_utf8(&bytes).is_err())
    .then(|| {
        let mut hasher = DefaultHasher::new();
        bytes.hash(&mut hasher);
        if size > PREVIEW_LIMIT {
            modified.hash(&mut hasher);
        }
        format!("{:016x}", hasher.finish())
    });
    if let Some(mime) = mime {
        return Ok(FilePreview {
            text: None,
            size,
            truncated: false,
            editable: false,
            media: Some(mime),
            revision,
        });
    }
    let mut preview = text_preview(bytes, size);
    preview.revision = revision;
    preview.editable = preview.editable && mutations::save_target(root, relative).is_ok();
    Ok(preview)
}

fn read_prefix(root: &Path, relative: &str, limit: u64) -> Result<(Vec<u8>, u64), String> {
    read_prefix_with_modified(root, relative, limit).map(|(bytes, size, _)| (bytes, size))
}

fn read_prefix_with_modified(
    root: &Path,
    relative: &str,
    limit: u64,
) -> Result<(Vec<u8>, u64, Option<SystemTime>), String> {
    if crate::remote_server::ssh_location(root).is_some() {
        return crate::remote_server::ssh_read_file(root, relative, limit)?
            .map(|(bytes, size)| (bytes, size, None))
            .ok_or_else(|| "This file no longer exists.".into());
    }
    let path = resolve(root, relative)?;
    let (file, metadata) = open_regular_file(&path)?;
    let mut bytes = Vec::new();
    file.take(limit)
        .read_to_end(&mut bytes)
        .map_err(|err| format!("Could not read this file: {err}"))?;
    Ok((bytes, metadata.len(), metadata.modified().ok()))
}

fn open_regular_file(path: &Path) -> Result<(fs::File, fs::Metadata), String> {
    let metadata_error = |err| format!("Could not read this file: {err}");
    let not_file = "Only regular files can be opened.";
    if !fs::metadata(path).map_err(metadata_error)?.is_file() {
        return Err(not_file.into());
    }
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NONBLOCK);
    }
    let file = options
        .open(path)
        .map_err(|err| format!("Could not open this file: {err}"))?;
    let metadata = file.metadata().map_err(metadata_error)?;
    if !metadata.is_file() {
        return Err(not_file.into());
    }
    Ok((file, metadata))
}

fn is_binary(bytes: &[u8]) -> bool {
    bytes[..bytes.len().min(8192)].contains(&0)
}

fn text_preview(bytes: Vec<u8>, size: u64) -> FilePreview {
    let binary = is_binary(&bytes);
    let truncated = size > PREVIEW_LIMIT;
    FilePreview {
        editable: !binary && !truncated && std::str::from_utf8(&bytes).is_ok(),
        text: (!binary).then(|| String::from_utf8_lossy(&bytes).into_owned()),
        size,
        truncated,
        media: None,
        revision: None,
    }
}

fn selected(host: &Host, expected: &Path) -> Result<Workspace, String> {
    let state = host.lock()?;
    let workspace = state.workspace()?;
    if workspace.root != expected {
        return Err("The selected workspace has changed.".into());
    }
    Ok(workspace.clone())
}

fn stack_path(path: &str) -> (&str, &str) {
    path.split_once('/').unwrap_or((path, ""))
}

fn stack_member(workspace: &Workspace, path: &str) -> Result<Option<(PathBuf, String)>, String> {
    let (name, rest) = stack_path(path);
    let Some((_, target, path)) = crate::stack::file_repos(workspace)?
        .into_iter()
        .find(|(label, _, _)| label == name)
    else {
        return Ok(None);
    };
    let root = match target {
        Target::Ssh { .. } => crate::remote_server::ssh_member_root(target, &path)?,
        _ => crate::stack::virtual_member_root(&target, &path)?,
    };
    Ok(Some((root, rest.to_owned())))
}

fn locate(workspace: &Workspace, path: &str) -> Result<(PathBuf, String), String> {
    if workspace.stack_name.is_none() {
        return Ok((workspace.root.clone(), path.to_owned()));
    }
    if let Some(location) = stack_member(workspace, path)? {
        return Ok(location);
    }
    stack_files::location(&workspace.main_root, path)
}

pub(crate) fn shared_stack_paths(
    root: &Path,
    members: &[(String, Target, String)],
    query: &str,
) -> Result<Vec<(u8, String)>, String> {
    let mut pending = vec![String::new()];
    let mut matches = Vec::new();
    while let Some(dir) = pending.pop() {
        for entry in stack_files::list(root, dir.trim_end_matches('/'))? {
            if dir.is_empty() && members.iter().any(|(label, _, _)| *label == entry.name) {
                continue;
            }
            let mut path = format!("{dir}{}", entry.name);
            if entry.dir {
                pending.push(format!("{path}/"));
                path.push('/');
            }
            if let Some(rank) = crate::workspace::path_rank(&path, query) {
                matches.push((rank, path));
            }
        }
    }
    Ok(matches)
}

fn list_in(workspace: &Workspace, path: &str) -> Result<Vec<Entry>, String> {
    if workspace.stack_name.is_none() {
        return list(&workspace.root, path);
    }
    if path.is_empty() {
        let mut projects: Vec<_> = crate::stack::file_repos(workspace)?
            .into_iter()
            .map(|(name, target, _)| Entry {
                name,
                dir: true,
                project: true,
                read_only: matches!(target, Target::Ssh { .. }),
            })
            .collect();
        let mut ordinary = stack_files::list(&workspace.main_root, "")?;
        ordinary.retain(|entry| !projects.iter().any(|project| project.name == entry.name));
        projects.extend(ordinary);
        return Ok(projects);
    }
    if let Some((root, rest)) = stack_member(workspace, path)? {
        return list(&root, &rest);
    }
    stack_files::list(&workspace.main_root, path)
}

#[derive(Default, Serialize)]
pub struct GitChanges {
    files: Vec<git_changes::FileDiff>,
    failures: Vec<MemberFailure>,
    omitted: Vec<String>,
}

#[derive(Serialize)]
struct MemberFailure {
    label: String,
    detail: String,
}

fn changes_in(workspace: &Workspace, member: Option<&str>) -> Result<GitChanges, String> {
    let mut result = GitChanges::default();
    if workspace.stack_name.is_none() {
        result.files = git_changes::changes(&workspace.root)?;
        return Ok(result);
    }
    if let Some(label) = member {
        if label.contains('/') {
            return Err("Choose a project in the stack first.".into());
        }
        let (root, _) =
            stack_member(workspace, label)?.ok_or("This project is no longer in the stack.")?;
        match member_changes(label, &root) {
            Ok(files) => result.files = files,
            Err(detail) => result.failures.push(MemberFailure {
                label: label.to_owned(),
                detail,
            }),
        }
        return Ok(result);
    }
    for (label, target, path) in crate::stack::file_repos(workspace)? {
        // A background refresh must not start a remote environment or connect over SSH.
        if !matches!(target, Target::Local) {
            result.omitted.push(label);
            continue;
        }
        match member_changes(&label, Path::new(&path)) {
            Ok(files) => result.files.extend(files),
            Err(detail) => result.failures.push(MemberFailure { label, detail }),
        }
    }
    Ok(result)
}

fn member_changes(label: &str, root: &Path) -> Result<Vec<git_changes::FileDiff>, String> {
    let mut files = git_changes::stack_changes(root)?;
    for file in &mut files {
        file.path = format!("{label}/{}", file.path);
    }
    Ok(files)
}

fn writable_location(
    workspace: &Workspace,
    path: &str,
    trust: &Path,
) -> Result<(PathBuf, String), String> {
    if workspace.stack_name.is_none() {
        return locate(workspace, path);
    }
    let (label, rest) = stack_path(path);
    if crate::stack::file_repos(workspace)?
        .iter()
        .any(|(name, _, _)| name == label)
    {
        return Ok((
            crate::stack::validated_file_root(workspace, label, trust)?,
            rest.to_owned(),
        ));
    }
    stack_files::location(&workspace.main_root, path)
}

fn mutate_in(
    workspace: &Workspace,
    trust: &Path,
    path: &str,
    action: &str,
    destination: Option<&str>,
) -> Result<(), String> {
    let destination = match (workspace.stack_name.is_some(), action, destination) {
        (true, "copy" | "move", Some(folder)) => {
            let (source, _) = stack_path(path);
            let (target, inside) = stack_path(folder);
            if source.is_empty() || source != target {
                return Err("Files can only be moved or copied within one project.".into());
            }
            Some(inside)
        }
        (_, _, other) => other,
    };
    let (root, rest) = if workspace.stack_name.is_some() {
        let (label, rest) = stack_path(path);
        (
            crate::stack::validated_file_root(workspace, label, trust)?,
            rest,
        )
    } else {
        (workspace.root.clone(), path)
    };
    mutations::mutate(&root, rest, action, destination)
}

#[tauri::command]
pub async fn list_workspace_dir(
    host: State<'_, Host>,
    workspace_root: PathBuf,
    path: String,
) -> Result<Vec<Entry>, String> {
    let host = host.inner().clone();
    run_blocking(move || list_in(&selected(&host, &workspace_root)?, &path)).await
}

#[tauri::command]
pub async fn read_workspace_file(
    host: State<'_, Host>,
    workspace_root: PathBuf,
    path: String,
) -> Result<FilePreview, String> {
    let host = host.inner().clone();
    run_blocking(move || {
        let (root, rest) = locate(&selected(&host, &workspace_root)?, &path)?;
        preview(&root, &rest)
    })
    .await
}

#[tauri::command]
pub async fn search_workspace_files(
    host: State<'_, Host>,
    workspace_root: PathBuf,
    stack_member: Option<String>,
    query: String,
    contents: bool,
) -> Result<search::Search, String> {
    let host = host.inner().clone();
    run_blocking(move || {
        search::search(
            &selected(&host, &workspace_root)?,
            stack_member.as_deref(),
            &query,
            contents,
        )
    })
    .await
}

/// Metadata only: do not read attachments or start a remote host during typing.
#[tauri::command]
pub async fn workspace_reference_stamps(
    host: State<'_, Host>,
    workspace_root: PathBuf,
    paths: Vec<String>,
) -> Result<Vec<Option<String>>, String> {
    let host = host.inner().clone();
    run_blocking(move || {
        let workspace = selected(&host, &workspace_root)?;
        let mut stamps = Vec::with_capacity(paths.len());
        for path in paths {
            let Ok((root, relative)) = locate(&workspace, &path) else {
                stamps.push(None);
                continue;
            };
            if crate::remote_server::ssh_location(&root).is_some()
                || crate::remote_server::wsl_location(&root).is_some()
            {
                stamps.push(Some("remote".to_owned()));
                continue;
            }
            stamps.push(resolve(&root, &relative).ok().and_then(|path| {
                let info = fs::metadata(path).ok()?;
                Some(format!("{}:{:?}", info.len(), info.modified().ok()?))
            }));
        }
        Ok(stamps)
    })
    .await
}

#[tauri::command]
pub async fn workspace_file_location(
    host: State<'_, Host>,
    workspace_root: PathBuf,
    path: String,
    reveal: bool,
) -> Result<String, String> {
    let host = host.inner().clone();
    run_blocking(move || shell_actions::location(&selected(&host, &workspace_root)?, &path, reveal))
        .await
}

#[tauri::command]
pub async fn load_workspace_file_state(
    app: AppHandle,
) -> Result<std::collections::BTreeMap<String, serde_json::Value>, String> {
    let directory = crate::app_data(&app)?.join("files-state");
    run_blocking(move || state::load(&directory)).await
}

#[tauri::command]
pub async fn write_workspace_file_state(
    app: AppHandle,
    key: String,
    value: Option<serde_json::Value>,
) -> Result<(), String> {
    let directory = crate::app_data(&app)?.join("files-state");
    run_blocking(move || state::write(&directory, key, value)).await
}

#[tauri::command]
pub async fn read_workspace_file_base(
    host: State<'_, Host>,
    workspace_root: PathBuf,
    path: String,
) -> Result<Option<String>, String> {
    let host = host.inner().clone();
    run_blocking(move || shell_actions::git_base(&selected(&host, &workspace_root)?, &path)).await
}

#[tauri::command]
pub async fn workspace_git_changes(
    host: State<'_, Host>,
    workspace_root: PathBuf,
    stack_member: Option<String>,
) -> Result<GitChanges, String> {
    let host = host.inner().clone();
    run_blocking(move || changes_in(&selected(&host, &workspace_root)?, stack_member.as_deref()))
        .await
}

#[tauri::command]
pub async fn workspace_stack_status(
    app: AppHandle,
    host: State<'_, Host>,
    workspace_root: PathBuf,
    check_remote: bool,
) -> Result<Vec<stack_status::RepositoryStatus>, String> {
    let trust_dir = crate::app_data(&app)?.join("ssh");
    let host = host.inner().clone();
    run_blocking(move || {
        let workspace = selected(&host, &workspace_root)?;
        if workspace.stack_name.is_none() {
            return Err("Select a stack to see its repositories.".into());
        }
        stack_status::overview(&workspace, &trust_dir, check_remote)
    })
    .await
}

#[tauri::command]
pub async fn mutate_workspace_entry(
    app: AppHandle,
    host: State<'_, Host>,
    workspace_root: PathBuf,
    path: String,
    action: String,
    destination: Option<String>,
) -> Result<(), String> {
    let host = host.inner().clone();
    let trust = crate::app_data(&app)?.join("ssh");
    run_blocking(move || {
        mutate_in(
            &selected(&host, &workspace_root)?,
            &trust,
            &path,
            &action,
            destination.as_deref(),
        )
    })
    .await
}

#[tauri::command]
pub async fn write_workspace_file(
    app: AppHandle,
    host: State<'_, Host>,
    workspace_root: PathBuf,
    path: String,
    text: String,
    base: Option<String>,
) -> Result<(), String> {
    let host = host.inner().clone();
    let trust = crate::app_data(&app)?.join("ssh");
    run_blocking(move || {
        write_in(
            &selected(&host, &workspace_root)?,
            &trust,
            &path,
            &text,
            base.as_deref(),
        )
    })
    .await
}

fn write_in(
    workspace: &Workspace,
    trust: &Path,
    path: &str,
    text: &str,
    base: Option<&str>,
) -> Result<(), String> {
    let (root, rest) = writable_location(workspace, path, trust)?;
    mutations::write_file(&root, &rest, text, base)
}

#[test]
fn paths_stay_inside_the_workspace() {
    let fixture = tempfile::tempdir().unwrap();
    fs::create_dir(fixture.path().join("src")).unwrap();
    fs::write(fixture.path().join("src/a.txt"), "hello").unwrap();
    fs::write(fixture.path().join("bin.dat"), [0u8, 1, 2]).unwrap();
    let names: Vec<_> = list(fixture.path(), "")
        .unwrap()
        .into_iter()
        .map(|entry| (entry.name, entry.dir))
        .collect();
    assert_eq!(names, [("src".into(), true), ("bin.dat".into(), false)]);
    assert_eq!(
        preview(fixture.path(), "src/a.txt")
            .unwrap()
            .text
            .as_deref(),
        Some("hello")
    );
    assert!(preview(fixture.path(), "bin.dat").unwrap().text.is_none());
    fs::write(fixture.path().join("a.gif"), b"GIF89a\x01\0").unwrap();
    assert_eq!(
        preview(fixture.path(), "a.gif").unwrap().media,
        Some("image/gif")
    );
    assert!(preview(fixture.path(), "src").is_err());
    assert!(list(fixture.path(), "..").is_err());
    assert!(list(fixture.path(), "src/../..").is_err());
}
