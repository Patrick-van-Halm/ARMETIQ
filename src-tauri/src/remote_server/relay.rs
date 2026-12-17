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
    collections::{HashMap, HashSet},
    fs,
    hash::{DefaultHasher, Hash, Hasher},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, Weak},
};

/// Copies larger than this are skipped; the engine then works without that file.
pub(super) const MAX_UPLOAD: u64 = 32 * 1024 * 1024;
const MAX_FILES: usize = 5000;
const MAX_SESSION: u64 = 512 * 1024 * 1024;
const STALE_MARKER: &str = ".armetiq-stale-mirror";
static UNSAVED_FAILURES: std::sync::LazyLock<Mutex<HashSet<PathBuf>>> =
    std::sync::LazyLock::new(Mutex::default);

pub(super) fn mirror_failed(dir: &Path, error: &str) {
    if fs::write(dir.join(STALE_MARKER), error).is_err() {
        UNSAVED_FAILURES
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(dir.to_owned());
        eprintln!("{error} Could not save the SSH session mirror warning.");
    }
}

fn check_mirror(dir: &Path) -> Result<(), String> {
    if dir
        .join(STALE_MARKER)
        .try_exists()
        .map_err(|e| e.to_string())?
        || UNSAVED_FAILURES
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .contains(dir)
    {
        return Err("The Windows copy of this SSH session is incomplete. ARMETIQ did not replace the remote history.".into());
    }
    Ok(())
}

/// Paths already copied over one connection: Windows path → (remote path, fingerprint).
#[derive(Default)]
pub(super) struct Uploads(Mutex<HashMap<PathBuf, (String, u64)>>);

pub(super) struct Relay<'a> {
    connection: &'a Arc<Connection>,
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

/// Uploadable files under `root` (or `root` itself), excluding links and local telemetry.
/// Returns `None` when the root is missing or the uploadable files are too large.
fn walk(root: &Path, limit: u64, session: bool) -> Option<(Vec<Entry>, u64)> {
    let mut entries = Vec::new();
    let mut fingerprint = DefaultHasher::new();
    let mut total = 0;
    let mut pending = vec![(root.to_path_buf(), String::new())];
    while let Some((path, relative)) = pending.pop() {
        if session && crate::session_recovery::desktop_only(&path) {
            continue;
        }
        let metadata = fs::symlink_metadata(&path).ok()?;
        if metadata.file_type().is_symlink() || crate::installer::is_reparse_point(&metadata) {
            continue;
        }
        if metadata.is_dir() {
            for child in fs::read_dir(&path).ok()? {
                let child = child.ok()?;
                let name = child.file_name().into_string().ok()?;
                let relative = if relative.is_empty() {
                    name
                } else {
                    format!("{relative}/{name}")
                };
                pending.push((child.path(), relative));
            }
        } else if metadata.is_file() && !crate::session_telemetry::is_telemetry_file(&path) {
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
        connection: &'a Arc<Connection>,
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
        if path
            .file_name()
            .is_some_and(|name| name == crate::context_limits::FILE_NAME)
        {
            let relative = map_context_limits(path, self.connection)?;
            return Ok(format!("{}/{relative}", info.files));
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
        let found = walk(root, MAX_UPLOAD, false);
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
        let (entries, _) = walk(scratch, MAX_UPLOAD, false)
            .ok_or("ARMETIQ's session files are missing or too large to copy.")?;
        self.send("files", relative, &entries)?;
        if let Some((dir, relative)) = &self.session {
            check_mirror(dir)?;
            let (entries, _) = walk(dir, MAX_SESSION, true)
                .ok_or("Could not read the conversation, or it is too large to copy.")?;
            let stage = format!("{relative}.upload-{}", uuid::Uuid::new_v4().simple());
            // Each put is acknowledged only after the server writes the bytes.
            let upload = if entries.is_empty() {
                self.connection.put(
                    "sessions",
                    &[(format!("{stage}/.armetiq-session"), Vec::new())],
                )
            } else {
                self.send("sessions", &stage, &entries)
            };
            let result = upload
                .and_then(|()| check_mirror(dir))
                .and_then(|()| self.replace_session(relative, &stage));
            if result.is_err() {
                let _ = self.connection.remove("sessions", &stage);
            }
            result?;
        }
        Ok(())
    }

    fn replace_session(&self, relative: &str, stage: &str) -> Result<(), String> {
        // Stage, destination and backup are siblings, so mv renames rather than copies.
        let script = r#"
set -eu
dest=$1 stage=$2 backup=$2.backup
if [ -e "$dest" ]; then mv -T -- "$dest" "$backup"; fi
if mv -T -- "$stage" "$dest"; then
    rm -rf -- "$backup" || :
else
    if [ -e "$backup" ]; then mv -T -- "$backup" "$dest"; fi
    exit 1
fi
"#;
        let root = &self.connection.info().sessions;
        let output = self.connection.exec(
            "sh",
            &[
                "-c",
                script,
                "armetiq",
                &format!("{root}/{relative}"),
                &format!("{root}/{stage}"),
            ],
            None,
        )?;
        if !output.status.success() {
            return Err(format!(
                "Could not replace the remote session: {}",
                String::from_utf8_lossy(&output.stderr).trim()
            ));
        }
        Ok(())
    }
}

// Unlike ordinary uploads, a running engine keeps reading the same limits path.
struct ContextUpload {
    local: PathBuf,
    connection: Weak<Connection>,
    relative: String,
}

static CONTEXT_UPLOADS: Mutex<Vec<ContextUpload>> = Mutex::new(Vec::new());

fn map_context_limits(path: &Path, connection: &Arc<Connection>) -> Result<String, String> {
    let mut uploads = CONTEXT_UPLOADS
        .lock()
        .map_err(|_| "Could not prepare the SSH context limits.")?;
    uploads.retain(|upload| upload.connection.strong_count() > 0);
    let weak = Arc::downgrade(connection);
    let existing = uploads
        .iter()
        .find(|upload| upload.local == path && upload.connection.ptr_eq(&weak));
    let relative = existing.map_or_else(
        || {
            format!(
                "u{}/{}",
                uuid::Uuid::new_v4().simple(),
                crate::context_limits::FILE_NAME
            )
        },
        |upload| upload.relative.clone(),
    );
    write_context_limits(connection, &relative, &read_context_limits(path)?)?;
    if existing.is_none() {
        uploads.push(ContextUpload {
            local: path.to_owned(),
            connection: weak,
            relative: relative.clone(),
        });
    }
    Ok(relative)
}

fn read_context_limits(path: &Path) -> Result<Vec<u8>, String> {
    match fs::read(path) {
        Ok(bytes) => Ok(bytes),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(b"[]".to_vec()),
        Err(error) => Err(format!("Could not read the context limits: {error}")),
    }
}

fn write_context_limits(
    connection: &Connection,
    relative: &str,
    bytes: &[u8],
) -> Result<(), String> {
    let stage = format!("{relative}.pending");
    connection.put("files", &[(stage.clone(), bytes.to_vec())])?;
    let root = &connection.info().files;
    let output = connection.exec(
        "mv",
        &[
            "-T",
            "--",
            &format!("{root}/{stage}"),
            &format!("{root}/{relative}"),
        ],
        None,
    )?;
    if !output.status.success() {
        return Err(format!(
            "Could not replace the SSH context limits: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(())
}

pub(crate) fn sync_context_limits(path: &Path) -> Result<(), String> {
    let mut uploads = CONTEXT_UPLOADS
        .lock()
        .map_err(|_| "Could not sync the SSH context limits.")?;
    uploads.retain(|upload| upload.connection.strong_count() > 0);
    let targets: Vec<_> = uploads
        .iter()
        .filter(|upload| upload.local == path)
        .filter_map(|upload| Some((upload.connection.upgrade()?, &upload.relative)))
        .collect();
    if targets.is_empty() {
        return Ok(());
    }
    let bytes = read_context_limits(path)?;
    let errors: Vec<_> = targets
        .into_iter()
        .filter_map(|(connection, relative)| {
            write_context_limits(&connection, relative, &bytes).err()
        })
        .collect();
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors.join("; "))
    }
}

/// Session folders that remote engines are using: registration, Windows folder, connection and remote folder.
type Live = Vec<(uuid::Uuid, PathBuf, Weak<Connection>, String)>;
static LIVE: Mutex<Live> = Mutex::new(Vec::new());

pub(super) struct SessionWatch(uuid::Uuid);

pub(super) fn watch_session(
    dir: PathBuf,
    connection: &Arc<Connection>,
    relative: String,
) -> SessionWatch {
    let id = uuid::Uuid::new_v4();
    if let Ok(mut live) = LIVE.lock() {
        live.push((id, dir, Arc::downgrade(connection), relative));
    }
    SessionWatch(id)
}

impl Drop for SessionWatch {
    fn drop(&mut self) {
        if let Ok(mut live) = LIVE.lock() {
            live.retain(|(id, ..)| *id != self.0);
        }
    }
}

/// Sends a session file that ARMETIQ changed on Windows to the engine using that session.
pub fn sync_session_file(path: &Path) -> Result<(), String> {
    if crate::session_telemetry::is_telemetry_file(path)
        || crate::session_recovery::desktop_only(path)
    {
        return Ok(());
    }
    let target = LIVE.lock().ok().and_then(|live| {
        live.iter()
            .rev()
            .find_map(|(_, dir, connection, relative)| {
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
    fn skips_telemetry_before_counting_upload_bytes() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("history.jsonl"), b"chat").unwrap();
        fs::create_dir(dir.path().join("nested")).unwrap();
        fs::write(
            dir.path().join("nested/history.telemetry.jsonl"),
            b"local only",
        )
        .unwrap();
        fs::write(dir.path().join("composer.json"), b"unsent prompt").unwrap();
        fs::write(dir.path().join("composer.draft-123"), b"pending save").unwrap();
        let (files, _) = walk(dir.path(), 4, true).unwrap();
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].relative, "history.jsonl");
    }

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
