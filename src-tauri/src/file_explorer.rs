use std::{
    fs,
    io::Read,
    path::{Component, Path, PathBuf},
};

use serde::Serialize;
use tauri::State;

use crate::{Host, run_blocking};

mod mutations;

const PREVIEW_LIMIT: u64 = 512 * 1024;

#[derive(Serialize)]
pub struct Entry {
    name: String,
    dir: bool,
}

#[derive(Serialize)]
pub struct FilePreview {
    /// None when the file looks binary.
    text: Option<String>,
    size: u64,
    truncated: bool,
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
            .map(|(name, dir)| Entry { name, dir })
            .collect()
    } else {
        local_entries(&resolve(root, relative)?)?
    };
    entries.sort_by(|a, b| {
        b.dir
            .cmp(&a.dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(entries)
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
            })
        })
        .collect();
    Ok(entries)
}

fn preview(root: &Path, relative: &str) -> Result<FilePreview, String> {
    if crate::remote_server::ssh_location(root).is_some() {
        let (bytes, size) = crate::remote_server::ssh_read_file(root, relative, PREVIEW_LIMIT)?
            .ok_or("This file no longer exists.")?;
        return Ok(text_preview(bytes, size));
    }
    let path = resolve(root, relative)?;
    let file = fs::File::open(&path).map_err(|err| format!("Could not open this file: {err}"))?;
    let size = file
        .metadata()
        .map_err(|err| format!("Could not read this file: {err}"))?
        .len();
    let mut bytes = Vec::new();
    file.take(PREVIEW_LIMIT)
        .read_to_end(&mut bytes)
        .map_err(|err| format!("Could not read this file: {err}"))?;
    Ok(text_preview(bytes, size))
}

fn text_preview(bytes: Vec<u8>, size: u64) -> FilePreview {
    let binary = bytes.iter().take(8192).any(|byte| *byte == 0);
    FilePreview {
        text: (!binary).then(|| String::from_utf8_lossy(&bytes).into_owned()),
        size,
        truncated: size > PREVIEW_LIMIT,
    }
}

fn session_root(host: &Host, session_id: &str, process_id: &str) -> Result<PathBuf, String> {
    Ok(host.lock()?.session(session_id, process_id)?.root.clone())
}

#[tauri::command]
pub async fn list_workspace_dir(
    host: State<'_, Host>,
    session_id: String,
    process_id: String,
    path: String,
) -> Result<Vec<Entry>, String> {
    let root = session_root(&host, &session_id, &process_id)?;
    run_blocking(move || list(&root, &path)).await
}

#[tauri::command]
pub async fn read_workspace_file(
    host: State<'_, Host>,
    session_id: String,
    process_id: String,
    path: String,
) -> Result<FilePreview, String> {
    let root = session_root(&host, &session_id, &process_id)?;
    run_blocking(move || preview(&root, &path)).await
}

#[tauri::command]
pub async fn mutate_workspace_entry(
    host: State<'_, Host>,
    session_id: String,
    process_id: String,
    path: String,
    action: String,
    destination: Option<String>,
) -> Result<(), String> {
    let root = session_root(&host, &session_id, &process_id)?;
    run_blocking(move || mutations::mutate(&root, &path, &action, destination.as_deref())).await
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
    assert!(list(fixture.path(), "..").is_err());
    assert!(list(fixture.path(), "src/../..").is_err());
}
