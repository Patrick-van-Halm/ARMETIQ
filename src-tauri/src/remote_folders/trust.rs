use super::program;
use std::{
    env,
    fs::{self, File, OpenOptions},
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
};

pub(super) const UNTRUSTED: &str =
    "The SSH host key is not trusted. Verify its fingerprint before connecting.";

pub(super) const TRUST_ERROR: &str =
    "Could not verify the SSH host key. Check the host and its known-hosts entries.";

#[derive(Clone)]
pub(super) struct Trust {
    app_file: PathBuf,
    allow_new: bool,
}

impl Trust {
    /// ARMETIQ's SSH folder, which holds its known hosts and private key copies.
    pub(super) fn dir(&self) -> &Path {
        self.app_file.parent().unwrap_or(Path::new(""))
    }

    pub(super) fn openssh_option(&self) -> Result<String, String> {
        let path = self.app_file.to_str().ok_or(TRUST_ERROR)?;
        if path.contains(['"', '\r', '\n']) || path.contains("${") {
            return Err(TRUST_ERROR.into());
        }
        #[cfg(windows)]
        let path = path.replace('\\', "/");
        #[cfg(not(windows))]
        let path = path.replace('\\', "\\\\");
        let path = path.replace('%', "%%");
        Ok(format!(
            "UserKnownHostsFile=\"{path}\" ~/.ssh/known_hosts ~/.ssh/known_hosts2"
        ))
    }

    pub(super) fn open(dir: &Path, allow_new: bool) -> Result<Self, String> {
        let mut builder = fs::DirBuilder::new();
        builder.recursive(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(dir).map_err(|_| TRUST_ERROR)?;
        Ok(Self {
            app_file: dir.join("armetiq_known_hosts"),
            allow_new,
        })
    }

    pub(super) fn lock(&self) -> Result<File, String> {
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(self.app_file.with_extension("lock"))
            .map_err(|_| TRUST_ERROR)?;
        // Only requests allowed to add a host key need exclusive access.
        let result = if self.allow_new {
            lock.try_lock()
        } else {
            lock.try_lock_shared()
        };
        result.map_err(|_| "Another SSH request is checking host keys. Try again in a moment.")?;
        match fs::symlink_metadata(&self.app_file) {
            Ok(metadata) if metadata.is_file() => (),
            Err(error) if error.kind() == ErrorKind::NotFound => (),
            _ => return Err(TRUST_ERROR.into()),
        }
        Ok(lock)
    }

    fn files(&self) -> Result<[PathBuf; 5], String> {
        let user = env::home_dir().ok_or(TRUST_ERROR)?.join(".ssh");
        let system = if cfg!(windows) {
            PathBuf::from(env::var_os("ProgramData").ok_or(TRUST_ERROR)?).join("ssh")
        } else {
            PathBuf::from("/etc/ssh")
        };
        Ok([
            self.app_file.clone(),
            user.join("known_hosts"),
            user.join("known_hosts2"),
            system.join("ssh_known_hosts"),
            system.join("ssh_known_hosts2"),
        ])
    }

    pub(super) fn has_entries(&self, host: &str, port: u16) -> Result<bool, String> {
        let _lock = self.lock()?;
        let host = known_name(host, port);
        for file in self.files()? {
            if host_entries(&file, &host)?
                .lines()
                .any(|line| !line.trim().is_empty() && !line.starts_with('#'))
            {
                return Ok(true);
            }
        }
        Ok(false)
    }

    pub(super) fn verify(
        &self,
        host: &str,
        port: u16,
        algorithm: &str,
        key: &str,
    ) -> Result<(), String> {
        let _lock = self.lock()?;
        let host = known_name(host, port);
        let mut known = false;
        let mut trusted = false;
        for file in self.files()? {
            let matches = host_entries(&file, &host)?;
            for line in matches.lines().filter(|line| !line.starts_with('#')) {
                let mut fields = line.split_ascii_whitespace();
                let Some(first) = fields.next() else { continue };
                known = true;
                if first == "@revoked" && fields.nth(2) == Some(key) {
                    return Err("The SSH host key has been revoked.".into());
                }
                if !first.starts_with('@') && fields.nth(1) == Some(key) {
                    trusted = true;
                }
            }
        }
        if trusted {
            return Ok(());
        }
        if known {
            return Err("The SSH host key does not match the known key. Verify the server before changing its known-hosts entry.".into());
        }
        if !self.allow_new {
            return Err(UNTRUSTED.into());
        }
        let mut options = OpenOptions::new();
        options.create(true).append(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&self.app_file).map_err(|_| TRUST_ERROR)?;
        writeln!(file, "\n{host} {algorithm} {key}").map_err(|_| TRUST_ERROR)?;
        file.sync_all().map_err(|_| TRUST_ERROR.into())
    }
}

fn known_name(host: &str, port: u16) -> String {
    let host = host.to_ascii_lowercase();
    if port == 22 {
        host
    } else {
        format!("[{host}]:{port}")
    }
}

fn host_entries(file: &Path, host: &str) -> Result<String, String> {
    match fs::metadata(file) {
        Ok(metadata) if metadata.is_file() => (),
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(String::new()),
        _ => return Err(TRUST_ERROR.into()),
    }
    // Let OpenSSH match host patterns, hashed names, and non-default ports.
    let result = program(if cfg!(windows) {
        "OpenSSH/ssh-keygen.exe"
    } else {
        "ssh-keygen"
    })?
    .args(["-F", host, "-f"])
    .arg(file)
    .output()
    .map_err(|_| TRUST_ERROR)?;
    if result.status.code() == Some(1) && result.stdout.is_empty() && result.stderr.is_empty() {
        return Ok(String::new());
    }
    if !result.status.success() || !result.stderr.is_empty() {
        return Err(TRUST_ERROR.into());
    }
    String::from_utf8(result.stdout).map_err(|_| TRUST_ERROR.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trust_readers_share_the_lock_but_enrollment_is_exclusive() {
        let dir = tempfile::tempdir().unwrap();
        let browse = Trust::open(dir.path(), false).unwrap();
        let enroll = Trust::open(dir.path(), true).unwrap();

        let first = browse.lock().unwrap();
        let second = browse.lock().unwrap();
        assert!(enroll.lock().is_err());
        drop((first, second));

        let enrollment = enroll.lock().unwrap();
        assert!(browse.lock().is_err());
        assert!(enroll.lock().is_err());
        drop(enrollment);
        assert!(browse.lock().is_ok());
    }
}
