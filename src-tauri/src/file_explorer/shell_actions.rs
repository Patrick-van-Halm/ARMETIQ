use std::{path::Path, process::Command};

use super::{PREVIEW_LIMIT, is_binary, resolve};
use crate::workspace::Workspace;

pub(super) fn location(workspace: &Workspace, path: &str, reveal: bool) -> Result<String, String> {
    let (root, relative) = super::locate(workspace, path)?;
    if let Some((_, remote)) = crate::remote_server::ssh_location(&root) {
        if reveal {
            return Err("SSH paths are not available in the local file explorer.".into());
        }
        if relative
            .split('/')
            .any(|part| matches!(part, "." | "..") || part.contains('\\'))
        {
            return Err("Only paths inside the workspace can be opened.".into());
        }
        return Ok(if relative.is_empty() {
            remote
        } else {
            format!("{}/{}", remote.trim_end_matches('/'), relative)
        });
    }
    let target = resolve(&root, &relative)?;
    let display = display_path(&target);
    if reveal {
        reveal_path(&target, &display)?;
    }
    Ok(display)
}

fn display_path(path: &Path) -> String {
    let name = path.to_string_lossy();
    if cfg!(windows) {
        if let Some(unc) = name.strip_prefix(r"\\?\UNC\") {
            return format!(r"\\{unc}");
        }
        if let Some(name) = name.strip_prefix(r"\\?\") {
            return name.to_owned();
        }
    }
    name.into_owned()
}

fn reveal_path(path: &Path, display: &str) -> Result<(), String> {
    #[cfg(windows)]
    let mut open = {
        use std::os::windows::process::CommandExt;
        // The native Explorer parser treats /select,"..." as one switch.
        // Canonical Windows paths cannot contain a double quote.
        let mut open = Command::new("explorer.exe");
        if path.is_dir() {
            open.arg(display);
        } else {
            open.raw_arg(format!("/select,\"{display}\""));
        }
        open
    };
    #[cfg(target_os = "macos")]
    let mut open = {
        let mut open = Command::new("open");
        open.args(["-R", display]);
        open
    };
    #[cfg(not(any(windows, target_os = "macos")))]
    let mut open = {
        let mut open = Command::new("xdg-open");
        open.arg(if path.is_dir() {
            path
        } else {
            path.parent().unwrap_or(path)
        });
        let _ = display;
        open
    };
    open.spawn()
        .map(|_| ())
        .map_err(|error| format!("Could not open the file explorer: {error}"))
}

pub(super) fn git_base(workspace: &Workspace, path: &str) -> Result<Option<String>, String> {
    let (root, relative) = if workspace.stack_name.is_some() {
        let Some(location) = super::stack_member(workspace, path)? else {
            return Ok(None);
        };
        location
    } else {
        super::locate(workspace, path)?
    };
    if relative.is_empty() {
        return Ok(None);
    }
    let object = format!("HEAD:./{relative}");
    let out = crate::workspace::git(&root, &["rev-parse", "--verify", &object])?;
    if !out.status.success() {
        return Ok(None);
    }
    let id = String::from_utf8_lossy(&out.stdout);
    let id = id.trim();
    if !matches!(id.len(), 40 | 64) || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("Git returned an invalid object ID.".into());
    }
    let size = crate::workspace::git(&root, &["cat-file", "-s", id])?;
    if !size.status.success()
        || !String::from_utf8_lossy(&size.stdout)
            .trim()
            .parse::<u64>()
            .is_ok_and(|size| size <= PREVIEW_LIMIT)
    {
        return Err("The Git version is too large to compare.".into());
    }
    let out = crate::workspace::git(&root, &["cat-file", "blob", id])?;
    if !out.status.success() || is_binary(&out.stdout) {
        return Err("The Git version is not a text file.".into());
    }
    String::from_utf8(out.stdout)
        .map(Some)
        .map_err(|_| "The Git version is not valid UTF-8.".into())
}

#[cfg(windows)]
pub(super) const RECYCLE_UNAVAILABLE: &str =
    "Windows could not move this entry to the Recycle Bin.";

#[cfg(windows)]
pub(super) fn recycle(path: &Path) -> Option<Result<(), String>> {
    use std::{ffi::OsStr, os::windows::ffi::OsStrExt};
    use windows_sys::Win32::{
        Storage::FileSystem::GetDriveTypeW,
        UI::Shell::{FO_DELETE, FOF_ALLOWUNDO, FOF_NOERRORUI, SHFILEOPSTRUCTW, SHFileOperationW},
    };

    let name = display_path(path);
    let drive = name.as_bytes().get(..3)?;
    if !drive[0].is_ascii_alphabetic() || &drive[1..] != b":\\" {
        return None;
    }
    let root: Vec<u16> = OsStr::new(&name[..3]).encode_wide().chain([0]).collect();
    // DRIVE_FIXED = 3. UNC shares, WSL, and removable drives don't reliably recycle.
    if unsafe { GetDriveTypeW(root.as_ptr()) } != 3 {
        return None;
    }
    // The Shell trims trailing spaces and dots and expands wildcards. Do not
    // hand it a name it could interpret as a different entry.
    if name[3..]
        .split('\\')
        .any(|part| part.ends_with([' ', '.']) || part.contains(['*', '?']))
    {
        return Some(Err(RECYCLE_UNAVAILABLE.into()));
    }
    let source: Vec<u16> = OsStr::new(&name).encode_wide().chain([0, 0]).collect();
    let mut operation = SHFILEOPSTRUCTW {
        wFunc: FO_DELETE,
        pFrom: source.as_ptr(),
        // Keep Shell confirmations enabled; Windows warns if it cannot recycle.
        fFlags: (FOF_ALLOWUNDO | FOF_NOERRORUI) as u16,
        ..Default::default()
    };
    let code = unsafe { SHFileOperationW(&mut operation) };
    Some(if operation.fAnyOperationsAborted != 0 {
        Err("Deletion was canceled.".into())
    } else if code == 0 {
        Ok(())
    } else if code == 2 && path.exists() {
        // Win32 still sees the exact entry, but the Shell could not find it.
        Err(RECYCLE_UNAVAILABLE.into())
    } else {
        Err(format!(
            "Windows could not move the entry to the Recycle Bin ({code})."
        ))
    })
}

#[cfg(not(windows))]
pub(super) fn recycle(_: &Path) -> Option<Result<(), String>> {
    None
}
