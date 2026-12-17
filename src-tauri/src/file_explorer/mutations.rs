use std::{
    ffi::OsStr,
    fs,
    io::{self, Read, Write},
    path::{Component, Path, PathBuf},
};

const OUTSIDE_WORKSPACE: &str = "Only paths inside the workspace can be changed.";
/// The frontend matches this text to offer overwriting.
const CHANGED_ON_DISK: &str = "This file changed on disk after you opened it.";

fn local_root(root: &Path) -> Result<PathBuf, String> {
    if crate::remote_server::ssh_location(root).is_some() {
        return Err("File changes are not supported in SSH workspaces.".into());
    }
    if !root.is_absolute() {
        return Err("The workspace folder must be an absolute path.".into());
    }
    root.canonicalize()
        .map_err(|err| format!("Could not open the workspace folder: {err}"))
}

/// Saves `text` over an existing file. With `base`, refuses when the file no
/// longer holds that text, so edits made by an agent are not overwritten.
pub(super) fn write_file(
    root: &Path,
    path: &str,
    text: &str,
    base: Option<&str>,
) -> Result<(), String> {
    let (file, _) = save_target(root, path)?;
    let parent = file.parent().ok_or(OUTSIDE_WORKSPACE)?;
    let save_error = |err: io::Error| format!("Could not save the file: {err}");
    let mut staged = tempfile::NamedTempFile::new_in(parent).map_err(save_error)?;
    staged.write_all(text.as_bytes()).map_err(save_error)?;

    // Revalidate after staging to keep the check-to-replace window small.
    let (target, metadata) = save_target(root, path)?;
    if target != file {
        return Err(CHANGED_ON_DISK.into());
    }
    staged
        .as_file()
        .set_permissions(metadata.permissions())
        .map_err(save_error)?;
    if let Some(base) = base {
        let (current, _) = super::open_regular_file(&file)?;
        let mut bytes = Vec::new();
        current
            .take(base.len() as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|err| format!("Could not read the file: {err}"))?;
        if bytes != base.as_bytes() {
            return Err(CHANGED_ON_DISK.into());
        }
    }
    staged.persist(&file).map_err(|err| save_error(err.error))?;
    Ok(())
}

pub(super) fn save_target(root: &Path, path: &str) -> Result<(PathBuf, fs::Metadata), String> {
    let file = resolve_entry(&local_root(root)?, path)?;
    let metadata = entry_metadata(&file)?;
    if !metadata.is_file() {
        return Err("Only files can be saved.".into());
    }
    Ok((file, metadata))
}

pub(super) fn mutate(
    root: &Path,
    path: &str,
    action: &str,
    destination: Option<&str>,
) -> Result<(), String> {
    if !matches!(
        action,
        "copy" | "move" | "delete" | "trash" | "rename" | "new-file" | "new-folder"
    ) {
        return Err("Unknown file action.".into());
    }
    let root = local_root(root)?;
    let source = resolve_entry(&root, path)?;
    if action == "new-file" || action == "new-folder" {
        if !entry_metadata(&source)?.is_dir() {
            return Err("New entries can only be created in a folder.".into());
        }
        return create_entry(&source.join(new_name(destination)?), action == "new-folder");
    }
    let name = source
        .strip_prefix(&root)
        .ok()
        .and_then(Path::file_name)
        .ok_or("The workspace folder itself cannot be changed.")?;
    let is_dir = entry_metadata(&source)?.is_dir();
    if action == "trash"
        && let Some(result) = super::shell_actions::recycle(&source)
    {
        return result;
    }
    if matches!(action, "trash" | "delete") {
        return if is_dir {
            fs::remove_dir_all(&source)
        } else {
            fs::remove_file(&source)
        }
        .map_err(|err| format!("Could not delete the entry: {err}"));
    }
    if action == "rename" {
        let parent = source.parent().ok_or(OUTSIDE_WORKSPACE)?;
        return publish(&source, &parent.join(new_name(destination)?), action);
    }

    let parent = resolve_entry(&root, destination.ok_or("Choose a destination folder.")?)?;
    if !entry_metadata(&parent)?.is_dir() {
        return Err("The destination must be a folder.".into());
    }
    if is_dir && parent.starts_with(&source) {
        return Err("A folder cannot be copied or moved inside itself.".into());
    }
    let target = parent.join(entry_name(name)?);
    match fs::symlink_metadata(&target) {
        Ok(_) => return Err("An entry with that name already exists in the destination.".into()),
        Err(err) if err.kind() == io::ErrorKind::NotFound => {}
        Err(err) => return Err(format!("Could not check the destination: {err}")),
    }
    if action == "copy" {
        // Keep incomplete copies out of the destination name, including when a
        // nested link or unreadable file interrupts the copy.
        let staging = tempfile::tempdir_in(&parent)
            .map_err(|err| format!("Could not prepare the copy: {err}"))?;
        let staged = staging.path().join("entry");
        copy_entry(&source, &staged)?;
        publish(&staged, &target, action)
    } else {
        publish(&source, &target, action)
    }
}

pub(super) fn resolve_entry(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let mut path = root.to_path_buf();
    for component in Path::new(relative).components() {
        match component {
            Component::CurDir => {}
            Component::Normal(name) => {
                path.push(entry_name(name)?);
                entry_metadata(&path)?;
            }
            _ => return Err(OUTSIDE_WORKSPACE.into()),
        }
    }
    let path = path
        .canonicalize()
        .map_err(|err| format!("Could not resolve the entry: {err}"))?;
    if !path.starts_with(root) {
        return Err(OUTSIDE_WORKSPACE.into());
    }
    Ok(path)
}

fn entry_name(name: &OsStr) -> Result<&OsStr, String> {
    // A colon can select an alternate data stream or drive on Windows.
    if cfg!(windows) && name.to_string_lossy().contains(':') {
        return Err(OUTSIDE_WORKSPACE.into());
    }
    Ok(name)
}

/// A single file or folder name typed by the user.
fn new_name(name: Option<&str>) -> Result<&OsStr, String> {
    let name = name.unwrap_or_default();
    let mut parts = Path::new(name).components();
    match (parts.next(), parts.next()) {
        (Some(Component::Normal(part)), None) if !name.contains(['/', '\\']) => entry_name(part),
        _ => Err("Enter a name without slashes, other than . or ..".into()),
    }
}

fn create_entry(target: &Path, dir: bool) -> Result<(), String> {
    let created = if dir {
        fs::create_dir(target)
    } else {
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(target)
            .map(drop)
    };
    created.map_err(|err| {
        if err.kind() == io::ErrorKind::AlreadyExists {
            "An entry with that name already exists here.".into()
        } else {
            format!("Could not create the entry: {err}")
        }
    })
}

pub(super) fn entry_metadata(path: &Path) -> Result<fs::Metadata, String> {
    let metadata =
        fs::symlink_metadata(path).map_err(|err| format!("Could not read the entry: {err}"))?;
    if metadata.is_symlink() || is_reparse_point(&metadata) {
        return Err("File changes through symbolic links are not supported.".into());
    }
    if !metadata.is_file() && !metadata.is_dir() {
        return Err("Only files and folders can be changed.".into());
    }
    Ok(metadata)
}

#[cfg(windows)]
fn is_reparse_point(metadata: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

    metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
}

#[cfg(not(windows))]
fn is_reparse_point(_: &fs::Metadata) -> bool {
    false
}

fn copy_entry(source: &Path, target: &Path) -> Result<(), String> {
    if entry_metadata(source)?.is_dir() {
        fs::create_dir(target).map_err(|err| format!("Could not create the copy: {err}"))?;
        let entries =
            fs::read_dir(source).map_err(|err| format!("Could not read the folder: {err}"))?;
        for entry in entries {
            let entry = entry.map_err(|err| format!("Could not read the folder: {err}"))?;
            copy_entry(&entry.path(), &target.join(entry_name(&entry.file_name())?))?;
        }
    } else {
        fs::copy(source, target).map_err(|err| format!("Could not copy the file: {err}"))?;
    }
    Ok(())
}

fn publish(source: &Path, target: &Path, action: &str) -> Result<(), String> {
    rename_new(source, target).map_err(|err| {
        if err.kind() == io::ErrorKind::AlreadyExists {
            "An entry with that name already exists in the destination.".into()
        } else {
            format!("Could not {action} the entry: {err}")
        }
    })
}

// std::fs::rename can replace an existing target. Use exclusive renames so a
// file created after the destination check cannot be overwritten.
#[cfg(windows)]
fn rename_new(source: &Path, target: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::MoveFileExW;

    let wide = |path: &Path| {
        path.as_os_str()
            .encode_wide()
            .chain([0])
            .collect::<Vec<_>>()
    };
    let source = wide(source);
    let target = wide(target);
    // SAFETY: Both pointers refer to NUL-terminated buffers kept alive for the call.
    if unsafe { MoveFileExW(source.as_ptr(), target.as_ptr(), 0) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn rename_new(source: &Path, target: &Path) -> io::Result<()> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};

    let source = CString::new(source.as_os_str().as_bytes())?;
    let target = CString::new(target.as_os_str().as_bytes())?;
    // SAFETY: Both pointers refer to live C strings.
    let result = unsafe {
        #[cfg(target_os = "linux")]
        {
            libc::renameat2(
                libc::AT_FDCWD,
                source.as_ptr(),
                libc::AT_FDCWD,
                target.as_ptr(),
                libc::RENAME_NOREPLACE,
            )
        }
        #[cfg(target_os = "macos")]
        {
            libc::renamex_np(source.as_ptr(), target.as_ptr(), libc::RENAME_EXCL)
        }
    };
    if result == -1 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
fn rename_new(_: &Path, _: &Path) -> io::Result<()> {
    Err(io::ErrorKind::Unsupported.into())
}

#[cfg(all(test, windows))]
#[test]
fn trash_does_not_delete_a_normalized_sibling() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().canonicalize().unwrap();
    fs::write(root.join("note.txt"), "keep this").unwrap();
    fs::write(root.join("note.txt "), "delete this").unwrap();

    let error = mutate(&root, "note.txt ", "trash", None).unwrap_err();
    assert_eq!(error, super::shell_actions::RECYCLE_UNAVAILABLE);
    assert!(root.join("note.txt ").is_file());

    mutate(&root, "note.txt ", "delete", None).unwrap();
    assert!(!root.join("note.txt ").exists());
    assert_eq!(
        fs::read_to_string(root.join("note.txt")).unwrap(),
        "keep this"
    );
}

#[cfg(all(test, any(windows, target_os = "linux", target_os = "macos")))]
#[test]
fn mutations_keep_workspace_entries_and_destinations_safe() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path();
    fs::create_dir_all(root.join("src/nested")).unwrap();
    fs::create_dir(root.join("target")).unwrap();
    fs::write(root.join("src/nested/data"), "data").unwrap();

    assert!(mutate(root, "", "delete", None).is_err());
    assert!(mutate(root, "../other", "delete", None).is_err());
    assert!(mutate(root, "src", "copy", Some("src/nested")).is_err());
    assert!(mutate(root, "src", "move", Some("src")).is_err());

    mutate(root, "src", "copy", Some("target")).unwrap();
    assert_eq!(
        fs::read_to_string(root.join("target/src/nested/data")).unwrap(),
        "data"
    );
    assert!(mutate(root, "src", "move", Some("target")).is_err());
    assert!(root.join("src/nested/data").is_file());
    mutate(root, "target/src", "delete", None).unwrap();
    mutate(root, "src/nested/data", "move", Some("")).unwrap();
    assert!(!root.join("src/nested/data").exists());
    assert_eq!(fs::read_to_string(root.join("data")).unwrap(), "data");

    mutate(root, "src", "new-folder", Some("made")).unwrap();
    mutate(root, "src/made", "new-file", Some("a.txt")).unwrap();
    assert!(mutate(root, "src/made", "new-file", Some("a.txt")).is_err());
    assert!(mutate(root, "src", "new-file", Some("../escape")).is_err());
    assert!(mutate(root, "src", "new-file", Some("..")).is_err());
    assert!(mutate(root, "data", "new-file", Some("x")).is_err());
    mutate(root, "src/made/a.txt", "rename", Some("b.txt")).unwrap();
    assert!(root.join("src/made/b.txt").is_file());
    assert!(mutate(root, "data", "rename", Some("src")).is_err());
    assert!(mutate(root, "data", "rename", Some("src/data")).is_err());

    write_file(root, "data", "new", Some("data")).unwrap();
    assert_eq!(fs::read_to_string(root.join("data")).unwrap(), "new");
    assert_eq!(
        write_file(root, "data", "lost", Some("data")).unwrap_err(),
        CHANGED_ON_DISK
    );
    assert_eq!(fs::read_to_string(root.join("data")).unwrap(), "new");
    write_file(root, "data", "forced", None).unwrap();
    assert_eq!(fs::read_to_string(root.join("data")).unwrap(), "forced");
    assert!(write_file(root, "src", "x", None).is_err());
    assert!(write_file(root, "missing", "x", None).is_err());
}

#[cfg(all(test, unix))]
#[test]
fn mutations_refuse_links_without_leaving_partial_copies() {
    use std::os::unix::fs::symlink;

    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path();
    fs::create_dir(root.join("src")).unwrap();
    fs::create_dir(root.join("target")).unwrap();
    fs::write(root.join("target/data"), "data").unwrap();
    symlink(root.join("target"), root.join("src/link")).unwrap();

    let preview = super::preview(root, "src/link/data").unwrap();
    assert_eq!(preview.text.as_deref(), Some("data"));
    assert!(!preview.editable);
    assert!(mutate(root, "src/link/data", "delete", None).is_err());
    assert!(mutate(root, "src/link", "delete", None).is_err());
    assert!(mutate(root, "target/data", "copy", Some("src/link")).is_err());
    assert!(mutate(root, "src", "copy", Some("target")).is_err());
    assert!(!root.join("target/src").exists());

    mutate(root, "src", "delete", None).unwrap();
    assert_eq!(
        fs::read_to_string(root.join("target/data")).unwrap(),
        "data"
    );
}
