//! Copies a session's Windows files to an SSH machine, which can't read them by path.
//!
//! - The session's temporary folder (ARMETIQ's extensions and generated settings) is copied
//!   whole, so extensions can import each other, and removed when the engine stops.
//! - The session folder is copied to `~/.armetiq-server/sessions/` and mirrored back while the
//!   engine runs (see `mirror` in `armetiq-server.js`), so Windows keeps the saved conversation.
//! - Any other existing Windows path, such as a setting or a skill, is copied on first use and
//!   reused by later sessions on the same connection while it is unchanged. A `SKILL.md` brings
//!   its folder. Missing paths get a remote path without a file.

use super::connection::Connection;
use std::{
    collections::HashMap,
    fs,
    hash::{DefaultHasher, Hash, Hasher},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, Weak},
};

/// Copies larger than this are skipped; the engine then works without that file.
const MAX_UPLOAD: u64 = 32 * 1024 * 1024;
const MAX_FILES: usize = 5000;
const MAX_SESSION: u64 = 512 * 1024 * 1024;

/// Paths already copied over one connection: Windows path → (remote path, fingerprint).
#[derive(Default)]
pub(super) struct Uploads(Mutex<HashMap<PathBuf, (String, u64)>>);

pub(super) struct Relay<'a> {
    connection: &'a Connection,
    uploads: &'a Uploads,
    scratch: (PathBuf, String),
    session: Option<(PathBuf, String)>,
}

struct Entry {
    relative: String,
    path: PathBuf,
}

/// The absolute Windows path in an argument or setting, if it is one.
fn windows_path(value: &str) -> Option<&Path> {
    let plain = value.strip_prefix(r"\\?\").unwrap_or(value);
    let drive =
        matches!(plain.as_bytes(), [letter, b':', b'\\', ..] if letter.is_ascii_alphabetic());
    (drive || plain.starts_with(r"\\")).then(|| Path::new(value))
}

fn join(base: &str, rest: &Path) -> String {
    let rest: Vec<_> = rest
        .components()
        .map(|part| part.as_os_str().to_string_lossy())
        .collect();
    if rest.is_empty() {
        base.to_owned()
    } else {
        format!("{base}/{}", rest.join("/"))
    }
}

/// Files under `root` (or `root` itself), without links. `None` when it is missing or too large.
fn walk(root: &Path, limit: u64) -> Option<(Vec<Entry>, u64)> {
    let mut entries = Vec::new();
    let mut fingerprint = DefaultHasher::new();
    let mut total = 0;
    let mut pending = vec![(root.to_path_buf(), String::new())];
    while let Some((path, relative)) = pending.pop() {
        let metadata = fs::symlink_metadata(&path).ok()?;
        if metadata.file_type().is_symlink() || crate::installer::is_reparse_point(&metadata) {
            continue;
        }
        if metadata.is_dir() {
            for child in fs::read_dir(&path).ok()?.filter_map(Result::ok) {
                let Some(name) = child.file_name().to_str().map(str::to_owned) else {
                    continue;
                };
                let relative = if relative.is_empty() {
                    name
                } else {
                    format!("{relative}/{name}")
                };
                pending.push((child.path(), relative));
            }
        } else if metadata.is_file() {
            total += metadata.len();
            (&relative, metadata.len(), metadata.modified().ok()).hash(&mut fingerprint);
            entries.push(Entry { relative, path });
            if total > limit || entries.len() > MAX_FILES {
                return None;
            }
        }
    }
    Some((entries, fingerprint.finish()))
}

impl<'a> Relay<'a> {
    pub(super) fn new(
        connection: &'a Connection,
        uploads: &'a Uploads,
        scratch: &Path,
        session: Option<&Path>,
    ) -> Self {
        // Sessions keep the Windows layout: `<checkout key>/<session id>`.
        let session = session.and_then(|dir| {
            let id = dir.file_name()?.to_str()?;
            let key = dir.parent()?.file_name()?.to_str()?;
            Some((dir.to_path_buf(), format!("{key}/{id}")))
        });
        let scratch_id = uuid::Uuid::new_v4().simple().to_string();
        Self {
            connection,
            uploads,
            scratch: (scratch.to_path_buf(), format!("scratch-{scratch_id}")),
            session,
        }
    }

    pub(super) fn scratch(&self) -> &str {
        &self.scratch.1
    }

    pub(super) fn session(&self) -> Option<&(PathBuf, String)> {
        self.session.as_ref()
    }

    /// The remote form of an argument or setting; Windows paths are copied as needed.
    pub(super) fn map(&self, value: &str) -> Result<String, String> {
        // The workspace itself is already on the remote machine.
        if let Some((_, linux)) = super::ssh_workspace::ssh_location(Path::new(value)) {
            return Ok(linux);
        }
        let Some(path) = windows_path(value) else {
            return Ok(value.to_owned());
        };
        let info = self.connection.info();
        if let Ok(rest) = path.strip_prefix(&self.scratch.0) {
            return Ok(join(&format!("{}/{}", info.files, self.scratch.1), rest));
        }
        if let Some((dir, relative)) = &self.session
            && let Ok(rest) = path.strip_prefix(dir)
        {
            return Ok(join(&format!("{}/{relative}", info.sessions), rest));
        }
        let skill = path
            .file_name()
            .is_some_and(|name| name.eq_ignore_ascii_case("SKILL.md"));
        let root = match path.parent() {
            Some(parent) if skill => parent,
            _ => path,
        };
        let remote = self.upload(root)?;
        Ok(if skill {
            format!(
                "{remote}/{}",
                path.file_name().unwrap_or_default().to_string_lossy()
            )
        } else {
            remote
        })
    }

    fn upload(&self, root: &Path) -> Result<String, String> {
        let name = root
            .file_name()
            .map_or("file".into(), |name| name.to_string_lossy().into_owned());
        let fresh = || format!("u{}/{name}", uuid::Uuid::new_v4().simple());
        let found = walk(root, MAX_UPLOAD);
        let mut uploads = self
            .uploads
            .0
            .lock()
            .map_err(|_| "Could not prepare files for the remote session.")?;
        let relative = match (found, uploads.get(root)) {
            (Some((_, fingerprint)), Some((relative, known))) if *known == fingerprint => {
                relative.clone()
            }
            (Some((entries, fingerprint)), _) => {
                let relative = fresh();
                self.send("files", &relative, &entries)?;
                uploads.insert(root.to_path_buf(), (relative.clone(), fingerprint));
                relative
            }
            // Missing or too large: the engine sees a path without a file.
            (None, _) => fresh(),
        };
        Ok(format!("{}/{relative}", self.connection.info().files))
    }

    fn send(&self, root: &str, base: &str, entries: &[Entry]) -> Result<(), String> {
        let files = entries
            .iter()
            .map(|entry| {
                let bytes = fs::read(&entry.path)
                    .map_err(|err| format!("Could not copy a file to the remote session: {err}"))?;
                Ok((join(base, Path::new(&entry.relative)), bytes))
            })
            .collect::<Result<Vec<_>, String>>()?;
        self.connection.put(root, &files)
    }

    /// Copies the temporary folder and the session folder. Call after mapping every value.
    pub(super) fn finish(&self) -> Result<(), String> {
        let (scratch, relative) = &self.scratch;
        let (entries, _) = walk(scratch, MAX_UPLOAD)
            .ok_or("ARMETIQ's session files are missing or too large to copy.")?;
        self.send("files", relative, &entries)?;
        if let Some((dir, relative)) = &self.session {
            self.connection.remove("sessions", relative)?;
            let (entries, _) = walk(dir, MAX_SESSION)
                .ok_or("This conversation is too large to open on the remote machine.")?;
            // A new session's folder is empty, but it must exist remotely.
            if entries.is_empty() {
                self.connection.put(
                    "sessions",
                    &[(format!("{relative}/.armetiq-session"), Vec::new())],
                )?;
            }
            self.send("sessions", relative, &entries)?;
        }
        Ok(())
    }
}

/// Session folders that remote engines are using: Windows folder → connection and remote folder.
type Live = Vec<(PathBuf, Weak<Connection>, String)>;
static LIVE: Mutex<Live> = Mutex::new(Vec::new());

pub(super) fn watch_session(dir: PathBuf, connection: &Arc<Connection>, relative: String) {
    if let Ok(mut live) = LIVE.lock() {
        live.push((dir, Arc::downgrade(connection), relative));
    }
}

pub(super) fn unwatch_session(dir: &Path) {
    if let Ok(mut live) = LIVE.lock() {
        live.retain(|(known, ..)| known != dir);
    }
}

/// Sends a session file that ARMETIQ changed on Windows to the engine using that session.
pub fn sync_session_file(path: &Path) -> Result<(), String> {
    let target = LIVE.lock().ok().and_then(|live| {
        live.iter().find_map(|(dir, connection, relative)| {
            let rest = path.strip_prefix(dir).ok()?;
            Some((connection.upgrade()?, join(relative, rest)))
        })
    });
    let Some((connection, relative)) = target else {
        return Ok(());
    };
    match fs::read(path) {
        Ok(bytes) => connection.put("sessions", &[(relative, bytes)]),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            connection.remove("sessions", &relative)
        }
        Err(error) => Err(format!("Could not read a session setting: {error}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_windows_paths() {
        assert!(windows_path(r"C:\Users\me").is_some());
        assert!(windows_path(r"\\?\C:\Users\me").is_some());
        assert!(windows_path(r"\\server\share").is_some());
        assert!(windows_path("--mode").is_none());
        assert!(windows_path("/home/me").is_none());
        assert!(windows_path("C:relative").is_none());
        assert_eq!(join("a/b", Path::new(r"c\d")), "a/b/c/d");
        assert_eq!(join("a", Path::new("")), "a");
    }
}
