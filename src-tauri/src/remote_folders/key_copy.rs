//! Windows OpenSSH ignores private keys whose permissions it can't confirm, which includes every
//! key on WSL or another network share (such as a `~/.ssh` linked into WSL). ARMETIQ then signs
//! in with a private copy in its app data that only the current Windows user can read.

use std::path::{Path, PathBuf};

const KEY_LIMIT: u64 = 64 * 1024;
const COPY_ERROR: &str = "Could not prepare the SSH key. Choose a key file in a Windows folder.";

/// The key file `ssh` should use: `key` itself, or a private copy of it when it's on a share.
pub(super) fn usable_key(key: &Path, ssh_dir: &Path) -> Result<PathBuf, String> {
    let real = std::fs::canonicalize(key).map_err(|_| "Choose a local SSH private key file.")?;
    if !on_share(&real) {
        return Ok(key.to_path_buf());
    }
    private_copy(&real, ssh_dir)
}

/// Whether a canonical path is on a network share (`\\?\UNC\…`), which includes WSL.
fn on_share(real: &Path) -> bool {
    real.to_str()
        .is_some_and(|path| path.to_ascii_uppercase().starts_with(r"\\?\UNC\"))
}

fn private_copy(real: &Path, ssh_dir: &Path) -> Result<PathBuf, String> {
    use sha2::{Digest, Sha256};
    use std::io::{Read, Write};
    let mut bytes = Vec::new();
    std::fs::File::open(real)
        .and_then(|file| file.take(KEY_LIMIT + 1).read_to_end(&mut bytes))
        .map_err(|_| "Could not read the SSH key file.")?;
    if bytes.len() as u64 > KEY_LIMIT {
        return Err("Choose an SSH private key file, not another file.".into());
    }
    let dir = ssh_dir.join("keys");
    std::fs::create_dir_all(&dir).map_err(|_| COPY_ERROR)?;
    let name = format!("{:x}", Sha256::digest(real.to_string_lossy().as_bytes()));
    let copy = dir.join(&name[..24]);
    if std::fs::read(&copy).is_ok_and(|saved| saved == bytes) {
        return Ok(copy);
    }
    // Lock the new file down before the key goes in, so it is never readable by others.
    let staged = tempfile::Builder::new()
        .prefix(".key-")
        .tempfile_in(&dir)
        .map_err(|_| COPY_ERROR)?;
    owner_only(staged.path())?;
    staged
        .as_file()
        .write_all(&bytes)
        .and_then(|()| staged.as_file().sync_all())
        .map_err(|_| COPY_ERROR)?;
    staged.persist(&copy).map_err(|_| COPY_ERROR)?;
    Ok(copy)
}

/// Removes inherited permissions and grants only the current user, as OpenSSH requires.
#[cfg(windows)]
fn owner_only(path: &Path) -> Result<(), String> {
    let user = match (std::env::var("USERDOMAIN"), std::env::var("USERNAME")) {
        (Ok(domain), Ok(name)) => format!("{domain}\\{name}"),
        (_, Ok(name)) => name,
        _ => return Err(COPY_ERROR.into()),
    };
    let mut icacls = super::program("icacls.exe")?;
    icacls
        .arg(path)
        .args(["/inheritance:r", "/grant:r", &format!("{user}:F")])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    {
        use std::os::windows::process::CommandExt;
        icacls.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    match icacls.status() {
        Ok(status) if status.success() => Ok(()),
        _ => Err(COPY_ERROR.into()),
    }
}

#[cfg(not(windows))]
fn owner_only(path: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))
        .map_err(|_| COPY_ERROR.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copies_only_keys_on_shares() {
        assert!(on_share(Path::new(
            r"\\?\UNC\wsl.localhost\Ubuntu\home\me\.ssh\id"
        )));
        assert!(on_share(Path::new(r"\\?\unc\server\share\id")));
        assert!(!on_share(Path::new(r"\\?\C:\Users\me\.ssh\id")));
    }
}
