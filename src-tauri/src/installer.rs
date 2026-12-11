use reqwest::blocking::{Client, Response};
use reqwest::redirect::Policy;
use semver::Version;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File, Metadata};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;
use zip::ZipArchive;

mod cleanup;
pub use cleanup::remove_old_engines;

const RELEASE_API: &str = "https://api.github.com/repos/earendil-works/pi/releases/latest";
const RELEASE_TAG_API: &str = "https://api.github.com/repos/earendil-works/pi/releases/tags";
const RELEASE_DOWNLOAD: &str = "https://github.com/earendil-works/pi/releases/download";
const ARCHIVE: &str = "pi-windows-x64.zip";
const SUMS: &str = "SHA256SUMS";
const MAX_METADATA: u64 = 2 * 1024 * 1024;
const MAX_ARCHIVE: u64 = 128 * 1024 * 1024;
const MAX_EXPANDED: u64 = 512 * 1024 * 1024;

#[derive(Clone, Deserialize)]
pub struct Release {
    tag_name: String,
    draft: bool,
    prerelease: bool,
    assets: Vec<Asset>,
}

#[derive(Clone, Deserialize)]
struct Asset {
    name: String,
    browser_download_url: String,
    size: u64,
}

fn installed_executable(install: &Path) -> Result<Option<PathBuf>, String> {
    let executable = install.join("pi.exe");
    match fs::symlink_metadata(install) {
        Ok(dir) => {
            if dir.is_dir()
                && !is_reparse_point(&dir)
                && fs::symlink_metadata(&executable)
                    .is_ok_and(|file| file.is_file() && !is_reparse_point(&file))
            {
                return Ok(Some(executable));
            }
            Err(format!(
                "Existing Pi engine path is not a complete managed install: {}",
                install.display()
            ))
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("Cannot check existing Pi engine install: {error}")),
    }
}

fn manifest_version(install: &Path) -> Result<Version, String> {
    #[derive(Deserialize)]
    struct Manifest {
        version: String,
    }

    let manifest = install.join("package.json");
    let unavailable = "Could not read the installed Pi engine version.";
    let metadata = fs::symlink_metadata(&manifest).map_err(|_| unavailable)?;
    if !metadata.is_file() || is_reparse_point(&metadata) {
        return Err(unavailable.into());
    }
    let mut bytes = Vec::new();
    File::open(manifest)
        .and_then(|file| file.take(MAX_METADATA + 1).read_to_end(&mut bytes))
        .map_err(|_| unavailable)?;
    if bytes.len() as u64 > MAX_METADATA {
        return Err(unavailable.into());
    }
    let manifest: Manifest = serde_json::from_slice(&bytes).map_err(|_| unavailable)?;
    let version = manifest.version.trim();
    if version.is_empty() || version.len() > 128 {
        return Err(unavailable.into());
    }
    Version::parse(version).map_err(|_| unavailable.into())
}

fn newest_versioned_install(app_data: &Path) -> Option<(Version, PathBuf)> {
    fs::read_dir(app_data)
        .ok()?
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name();
            let version = Version::parse(name.to_str()?.strip_prefix("pi-v")?).ok()?;
            let dir = entry.path();
            let exe = installed_executable(&dir).ok()??;
            (manifest_version(&dir).ok()? == version).then_some((version, exe))
        })
        .max_by(|(a, _), (b, _)| a.cmp_precedence(b))
}

pub fn current_executable(app_data: &Path) -> Result<Option<PathBuf>, String> {
    let legacy = app_data.join("pi");
    let existing = installed_executable(&legacy);
    if let Some((version, executable)) = newest_versioned_install(app_data)
        && !(existing.as_ref().is_ok_and(|path| path.is_some())
            && manifest_version(&legacy).is_ok_and(|old| old.cmp_precedence(&version).is_gt()))
    {
        return Ok(Some(executable));
    }
    existing
}

pub fn installed_version(app_data: &Path) -> Result<Option<Version>, String> {
    current_executable(app_data)?
        .as_deref()
        .and_then(Path::parent)
        .map(manifest_version)
        .transpose()
}

pub fn ensure_installed(app_data: &Path) -> Result<PathBuf, String> {
    if !cfg!(all(windows, target_arch = "x86_64")) {
        return Err("Managed Pi engine installation requires Windows x64.".into());
    }
    if let Some(executable) = current_executable(app_data)? {
        return Ok(executable);
    }
    let client = download_client()?;
    let release = latest_release(&client)?;
    download_install(app_data, &client, &release, "pi", None)?;
    Ok(app_data.join("pi").join("pi.exe"))
}

pub fn check_release() -> Result<Release, String> {
    latest_release(&download_client()?)
}

pub fn install_update(app_data: &Path, release: &Release) -> Result<Version, String> {
    let installed = installed_version(app_data)?.ok_or("The Pi engine is not installed.")?;
    let version = release.version()?;
    if !version.cmp_precedence(&installed).is_gt() {
        return Err("No newer Pi engine update is available.".into());
    }
    // Existing processes keep using their original engine directory.
    download_install(
        app_data,
        &download_client()?,
        release,
        &format!("pi-v{version}"),
        Some(&version),
    )?;
    Ok(version)
}

fn download_client() -> Result<Client, String> {
    Client::builder()
        .user_agent("Armetiq-Pi-Installer")
        .use_rustls_tls()
        .https_only(true)
        .referer(false)
        .connect_timeout(Duration::from_secs(10))
        .redirect(Policy::custom(|attempt| {
            let url = attempt.url();
            if attempt.previous().len() <= 4
                && attempt.previous().first().and_then(|url| url.host_str()) == Some("github.com")
                && url.scheme() == "https"
                && url.port().is_none()
                && url.username().is_empty()
                && url.password().is_none()
                && matches!(
                    url.host_str(),
                    Some("release-assets.githubusercontent.com" | "objects.githubusercontent.com")
                )
            {
                attempt.follow()
            } else {
                attempt.error("Unexpected Pi engine release redirect")
            }
        }))
        .build()
        .map_err(|error| format!("Cannot create Pi engine download client: {error}"))
}

fn latest_release(client: &Client) -> Result<Release, String> {
    let release = fetch_release(client, RELEASE_API)?;
    release.asset(ARCHIVE, MAX_ARCHIVE)?;
    Ok(release)
}

/// A Linux engine archive pinned to `version`: its URL, size and SHA-256 from the release.
#[derive(Deserialize, Serialize)]
pub struct LinuxArchive {
    pub url: String,
    pub size: u64,
    pub sha256: String,
}

/// Release assets are immutable per tag, so the metadata is saved in app data. Cold installs on
/// many remotes then share one GitHub API call; the remote still verifies size and SHA-256.
pub fn linux_archive(
    app_data: &Path,
    version: &Version,
    machine: &str,
) -> Result<LinuxArchive, String> {
    let name = match machine {
        "x86_64" | "amd64" => "pi-linux-x64.tar.gz",
        "aarch64" | "arm64" => "pi-linux-arm64.tar.gz",
        _ => return Err("The remote machine's processor isn't supported. ARMETIQ server needs x64 or ARM64 Linux.".into()),
    };
    let cache = app_data
        .join("pi-linux-archives")
        .join(format!("v{version}-{name}.json"));
    if let Some(archive) = cached_archive(&cache, version, name) {
        return Ok(archive);
    }
    let archive = fetch_linux_archive(version, name)?;
    // A failed cache write only costs a later API call.
    let _ = save_archive(&cache, &archive);
    Ok(archive)
}

fn cached_archive(cache: &Path, version: &Version, name: &str) -> Option<LinuxArchive> {
    let archive: LinuxArchive = serde_json::from_slice(&fs::read(cache).ok()?).ok()?;
    let valid = archive.url == format!("{RELEASE_DOWNLOAD}/v{version}/{name}")
        && (1..=MAX_ARCHIVE).contains(&archive.size)
        && archive.sha256.len() == 64
        && archive
            .sha256
            .bytes()
            .all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f'));
    valid.then_some(archive)
}

fn save_archive(cache: &Path, archive: &LinuxArchive) -> Result<(), String> {
    let dir = cache.parent().ok_or("No cache folder.")?;
    fs::create_dir_all(dir).map_err(|error| error.to_string())?;
    let mut file = tempfile::NamedTempFile::new_in(dir).map_err(|error| error.to_string())?;
    serde_json::to_writer(&mut file, archive).map_err(|error| error.to_string())?;
    // Concurrent starts write identical contents, so replacing an existing file is safe.
    file.persist(cache).map_err(|error| error.to_string())?;
    Ok(())
}

fn fetch_linux_archive(version: &Version, name: &str) -> Result<LinuxArchive, String> {
    let client = download_client()?;
    let release = fetch_release(&client, &format!("{RELEASE_TAG_API}/v{version}"))?;
    if &release.version()? != version {
        return Err("The Pi engine release doesn't match the installed version.".into());
    }
    let asset = release.asset(name, MAX_ARCHIVE)?;
    let mut sums = Vec::new();
    download(&client, release.asset(SUMS, 64 * 1024)?, 20, &mut sums)?;
    Ok(LinuxArchive {
        url: asset.browser_download_url.clone(),
        size: asset.size,
        sha256: archive_digest(&sums, name)?.to_ascii_lowercase(),
    })
}

fn fetch_release(client: &Client, url: &str) -> Result<Release, String> {
    let response = get(client, url, "Pi engine release metadata", 20)?;
    let mut metadata = Vec::new();
    response
        .take(MAX_METADATA + 1)
        .read_to_end(&mut metadata)
        .map_err(|error| format!("Cannot read Pi engine release metadata: {}.", error.kind()))?;
    if metadata.is_empty() || metadata.len() as u64 > MAX_METADATA {
        return Err("Unexpected Pi engine release metadata size.".into());
    }
    let release: Release = serde_json::from_slice(&metadata)
        .map_err(|error| format!("Cannot parse Pi engine release metadata: {error}"))?;
    if release.draft
        || release.prerelease
        || !release
            .tag_name
            .starts_with(|c: char| c.is_ascii_alphanumeric())
        || !release
            .tag_name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-' | b'_'))
    {
        return Err("Unexpected Pi engine release tag or status.".into());
    }
    release.asset(SUMS, 64 * 1024)?;
    Ok(release)
}

fn download_install(
    app_data: &Path,
    client: &Client,
    release: &Release,
    destination: &str,
    expected_version: Option<&Version>,
) -> Result<(), String> {
    let archive_asset = release.asset(ARCHIVE, MAX_ARCHIVE)?;
    let sums_asset = release.asset(SUMS, 64 * 1024)?;
    let mut sums = Vec::new();
    download(client, sums_asset, 20, &mut sums)?;
    let expected = archive_digest(&sums, ARCHIVE)?;

    fs::create_dir_all(app_data).map_err(|error| format!("Cannot create app data: {error}"))?;
    let app_data =
        fs::canonicalize(app_data).map_err(|error| format!("Cannot resolve app data: {error}"))?;
    let stage = tempfile::tempdir_in(&app_data)
        .map_err(|error| format!("Cannot stage Pi engine install: {error}"))?;
    let mut archive = tempfile::tempfile_in(stage.path())
        .map_err(|error| format!("Cannot stage Pi engine archive: {error}"))?;
    download(client, archive_asset, 120, &mut archive)?;

    let archive_error = |error| format!("Cannot read staged Pi engine archive: {error}");
    archive.rewind().map_err(archive_error)?;
    let mut digest = Sha256::new();
    io::copy(&mut archive, &mut digest).map_err(archive_error)?;
    if !format!("{:x}", digest.finalize()).eq_ignore_ascii_case(expected) {
        return Err("Pi engine archive SHA-256 does not match SHA256SUMS.".into());
    }
    archive.rewind().map_err(archive_error)?;

    let staged_install = stage.path().join("pi");
    fs::create_dir(&staged_install)
        .map_err(|error| format!("Cannot stage Pi engine install: {error}"))?;
    extract(archive, &staged_install)?;
    check_executable(&staged_install.join("pi.exe"))?;
    if let Some(expected) = expected_version
        && &manifest_version(&staged_install)? != expected
    {
        return Err("Downloaded Pi engine version does not match the release.".into());
    }
    publish(&staged_install, &app_data.join(destination))
        .map_err(|error| format!("Cannot publish Pi engine install without replacing it: {error}"))
}

impl Release {
    pub fn version(&self) -> Result<Version, String> {
        let tag = self.tag_name.strip_prefix('v').unwrap_or(&self.tag_name);
        let version = Version::parse(tag).map_err(|_| "Invalid Pi engine release version.")?;
        if !version.pre.is_empty() {
            return Err("Expected a stable Pi engine release.".into());
        }
        Ok(version)
    }

    fn asset(&self, name: &str, max_size: u64) -> Result<&Asset, String> {
        let mut matches = self.assets.iter().filter(|asset| asset.name == name);
        let asset = matches
            .next()
            .ok_or_else(|| format!("Pi engine release is missing {name}."))?;
        if matches.next().is_some()
            || !(1..=max_size).contains(&asset.size)
            || asset.browser_download_url != format!("{RELEASE_DOWNLOAD}/{}/{name}", self.tag_name)
        {
            return Err(format!("Invalid release metadata for {name}."));
        }
        Ok(asset)
    }
}

fn get(client: &Client, url: &str, label: &str, timeout: u64) -> Result<Response, String> {
    let response = client
        .get(url)
        .header(reqwest::header::ACCEPT_ENCODING, "identity")
        .timeout(Duration::from_secs(timeout))
        .send()
        .map_err(|error| format!("Cannot fetch {label}: {}", error.without_url()))?;
    if response.status() != reqwest::StatusCode::OK {
        return Err(format!("Cannot fetch {label}: HTTP {}.", response.status()));
    }
    Ok(response)
}

fn download(
    client: &Client,
    asset: &Asset,
    timeout: u64,
    out: &mut impl Write,
) -> Result<(), String> {
    let response = get(client, &asset.browser_download_url, &asset.name, timeout)?;
    if response
        .content_length()
        .is_some_and(|size| size != asset.size)
    {
        return Err(format!("Unexpected download size for {}.", asset.name));
    }
    let size = io::copy(&mut response.take(asset.size + 1), out)
        .map_err(|error| format!("Cannot save {}: {}", asset.name, error.kind()))?;
    if size != asset.size {
        return Err(format!("Unexpected download size for {}.", asset.name));
    }
    Ok(())
}

fn archive_digest<'a>(sums: &'a [u8], archive: &str) -> Result<&'a str, String> {
    let sums = std::str::from_utf8(sums).map_err(|_| "Pi engine SHA256SUMS is not UTF-8.")?;
    let mut hashes = sums.lines().filter_map(|line| {
        let (hash, name) = line.split_once(' ')?;
        (name.strip_prefix([' ', '*'])? == archive).then_some(hash)
    });
    let hash = hashes
        .next()
        .ok_or_else(|| format!("Pi engine SHA256SUMS is missing {archive}."))?;
    if hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) || hashes.next().is_some() {
        return Err("Invalid or duplicate Pi engine archive SHA-256.".into());
    }
    Ok(hash)
}

fn extract(archive: File, destination: &Path) -> Result<(), String> {
    extract_zip(archive, destination, "", "Pi engine")?;
    if !destination.join("pi.exe").is_file() || !destination.join("assets").is_dir() {
        return Err("Pi engine ZIP is missing root pi.exe or assets directory.".into());
    }
    Ok(())
}

// Extracts a ZIP without links, unsafe names, or a size beyond the limits. Entries must sit
// under `prefix`, which is removed from their paths.
pub(crate) fn extract_zip(
    archive: File,
    destination: &Path,
    prefix: &str,
    label: &str,
) -> Result<(), String> {
    let mut zip =
        ZipArchive::new(archive).map_err(|error| format!("Invalid {label} ZIP: {error}"))?;
    if zip.len() > 20_000 {
        return Err(format!("{label} ZIP contains too many entries."));
    }
    let mut total = 0u64;
    let extract_error = |error| format!("Cannot extract {label} archive: {error}");
    for index in 0..zip.len() {
        let entry = zip
            .by_index(index)
            .map_err(|error| format!("Invalid {label} ZIP entry: {error}"))?;
        let directory = entry.is_dir();
        let name = entry
            .name()
            .strip_prefix(prefix)
            .ok_or_else(|| format!("{label} ZIP has an entry outside its root folder."))?;
        let name = name.strip_suffix('/').unwrap_or(name);
        if name.is_empty() {
            continue;
        }
        let path = entry_path(name)?;
        let size = entry.size();
        let expected_type = if directory { 0o040000 } else { 0o100000 };
        if entry.unix_mode().is_some_and(|mode| {
            let kind = mode & 0o170000;
            kind != 0 && kind != expected_type
        }) || (directory && size != 0)
        {
            return Err(format!(
                "{label} ZIP contains a link or unsupported entry type."
            ));
        }
        total = total
            .checked_add(size)
            .filter(|size| *size <= MAX_EXPANDED)
            .ok_or_else(|| format!("{label} ZIP exceeds the extraction size limit."))?;

        let target = destination.join(path);
        if directory {
            fs::create_dir_all(target).map_err(extract_error)?;
        } else {
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent).map_err(extract_error)?;
            }
            let mut file = File::create_new(target).map_err(extract_error)?;
            if io::copy(&mut entry.take(size + 1), &mut file).map_err(extract_error)? != size {
                return Err(format!("Incorrect expanded size for {label} ZIP entry."));
            }
        }
    }
    Ok(())
}

fn entry_path(name: &str) -> Result<&Path, String> {
    // ZIP uses forward slashes; reject Windows aliases before joining the path.
    if name.len() > 1024
        || name.split('/').count() > 32
        || name.split('/').any(|part| {
            if part.is_empty()
                || part.ends_with(['.', ' '])
                || part
                    .chars()
                    .any(|c| c.is_control() || "\\:<>\"|?*".contains(c))
            {
                return true;
            }
            let stem = part
                .split('.')
                .next()
                .unwrap_or_default()
                .trim_end_matches(' ')
                .to_ascii_uppercase();
            matches!(
                stem.as_str(),
                "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
            ) || matches!(
                stem.strip_prefix("COM")
                    .or_else(|| stem.strip_prefix("LPT")),
                Some("1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³")
            )
        })
    {
        return Err("The archive contains an unsafe Windows path.".into());
    }
    Ok(Path::new(name))
}

pub(crate) fn check_executable(path: &Path) -> Result<(), String> {
    const INVALID: &str = "The download does not contain a valid Windows x64 program.";
    let invalid = |_| INVALID;
    let mut file = File::open(path).map_err(invalid)?;
    let mut dos = [0; 64];
    file.read_exact(&mut dos).map_err(invalid)?;
    let offset = u32::from_le_bytes([dos[60], dos[61], dos[62], dos[63]]) as u64;
    if &dos[..2] != b"MZ" || offset < 64 {
        return Err(INVALID.into());
    }
    file.seek(SeekFrom::Start(offset)).map_err(invalid)?;
    let mut pe = [0; 26];
    file.read_exact(&mut pe).map_err(invalid)?;
    let sections = u16::from_le_bytes([pe[6], pe[7]]) as u64;
    let optional_len = u16::from_le_bytes([pe[20], pe[21]]) as u64;
    let flags = u16::from_le_bytes([pe[22], pe[23]]);
    if &pe[..6] != b"PE\0\0\x64\x86"
        || pe[24..] != [0x0b, 0x02]
        || flags & 0x2002 != 0x0002
        || sections == 0
        || optional_len < 112
        || offset + 24 + optional_len + sections * 40 > file.metadata().map_err(invalid)?.len()
    {
        return Err(INVALID.into());
    }
    Ok(())
}

pub(crate) fn is_reparse_point(metadata: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    metadata.file_type().is_symlink()
}

#[cfg(windows)]
pub(crate) fn publish(from: &Path, to: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn MoveFileW(existing: *const u16, new: *const u16) -> i32;
    }

    let from: Vec<_> = from.as_os_str().encode_wide().chain([0]).collect();
    let to: Vec<_> = to.as_os_str().encode_wide().chain([0]).collect();
    // Both paths are absolute and on the same volume; MoveFileW never replaces a destination.
    // SAFETY: Both pointers refer to live, NUL-terminated UTF-16 buffers.
    if unsafe { MoveFileW(from.as_ptr(), to.as_ptr()) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(not(windows))]
pub(crate) fn publish(_: &Path, _: &Path) -> io::Result<()> {
    Err(io::ErrorKind::Unsupported.into())
}

#[cfg(test)]
mod tests {
    use super::entry_path;
    use std::path::Path;

    #[test]
    fn linux_archive_cache_is_used_only_when_it_matches_the_pinned_release() {
        let dir = tempfile::tempdir().unwrap();
        let cache = dir.path().join("archive.json");
        let version = semver::Version::new(1, 2, 3);
        let name = "pi-linux-x64.tar.gz";
        let archive = super::LinuxArchive {
            url: format!("{}/v1.2.3/{name}", super::RELEASE_DOWNLOAD),
            size: 42,
            sha256: "a".repeat(64),
        };
        assert!(super::cached_archive(&cache, &version, name).is_none());
        super::save_archive(&cache, &archive).unwrap();
        let hit = super::cached_archive(&cache, &version, name).unwrap();
        assert_eq!(
            (hit.url, hit.size, hit.sha256),
            (archive.url, 42, "a".repeat(64))
        );
        // Another version, another asset or a tampered digest falls back to fetching.
        assert!(super::cached_archive(&cache, &semver::Version::new(1, 2, 4), name).is_none());
        assert!(super::cached_archive(&cache, &version, "pi-linux-arm64.tar.gz").is_none());
        std::fs::write(&cache, r#"{"url":"x","size":42,"sha256":"zz"}"#).unwrap();
        assert!(super::cached_archive(&cache, &version, name).is_none());
    }

    #[test]
    fn archive_assets_cannot_escape_or_alias_windows_paths() {
        assert_eq!(
            entry_path("assets/icons/pi.svg").unwrap(),
            Path::new("assets/icons/pi.svg")
        );
        for name in [
            "assets/../pi.exe",
            "C:/pi.exe",
            "assets\\pi.exe",
            "pi.exe:stream",
            "assets/NUL.txt",
            "assets/dir./pi.exe",
        ] {
            assert!(entry_path(name).is_err(), "accepted {name}");
        }
    }
}
