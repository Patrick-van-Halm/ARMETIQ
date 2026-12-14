#![cfg(windows)]

use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::os::windows::fs::MetadataExt;
use std::path::{Component, Path, PathBuf, Prefix};
use std::ptr::{null, null_mut};
use std::slice;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tempfile::NamedTempFile;
use windows_sys::Win32::Security::Cryptography::{
    CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
};
use windows_sys::Win32::{
    Foundation::LocalFree, Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT,
};

const MAX_REQUEST_BYTES: usize = 256 * 1024;
const MAX_RECORD_BYTES: usize = 512 * 1024;
const RECORD_SUFFIX: &str = ".dpapi";
const INVALID_DIR: &str = "ARMETIQ_CREDENTIAL_DIR must name an absolute filesystem directory";
const READ_ERROR: &str = "Could not read credential vault";
const WRITE_ERROR: &str = "Could not write credential vault";
const INVALID_RECORD: &str = "Invalid credential vault record";

pub(crate) const TERRA_VAULT_ENV: &str = "ARMETIQ_STACK_TERRA_VAULT_DIR";
pub(crate) const TERRA_VAULT_SCOPE_ENV: &str = "ARMETIQ_VAULT_TERRA_READ_ONLY";
const TERRA_PROVIDER: &str = "openai-codex";
const TERRA_DENIED: &str =
    "The benchmark vault allows only OpenAI Codex credential listing and reading";
// Pi refreshes at five minutes; leave an extra minute for clock skew and relay time.
const TERRA_MIN_VALIDITY_MS: u64 = 6 * 60 * 1000;

type VaultResult<T> = Result<T, &'static str>;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
enum Request {
    Read {
        provider: String,
    },
    List {},
    Write {
        provider: String,
        credential: Value,
    },
    Remove {
        provider: String,
    },
    /// The Windows Claude Code sign-in's access token, for Claude agents on WSL or SSH machines.
    ClaudeAccess {},
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    provider_id: String,
    credential: Value,
}

pub(crate) fn run_helper() {
    let response = match handle_request(io::stdin().lock()) {
        Ok(value) => json!({ "ok": true, "value": value }),
        Err(error) => json!({ "ok": false, "error": error }),
    };
    let _ = writeln!(io::stdout().lock(), "{response}");
}

fn handle_request(input: impl Read) -> VaultResult<Value> {
    let mut bytes = Vec::new();
    input
        .take((MAX_REQUEST_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "Could not read credential vault request")?;
    if bytes.len() > MAX_REQUEST_BYTES {
        return Err("Credential vault request too large");
    }
    let request = serde_json::from_slice(&bytes).map_err(|_| "Invalid credential vault request")?;
    if let Some(scope) = std::env::var_os(TERRA_VAULT_SCOPE_ENV) {
        if scope != "1" {
            return Err(TERRA_DENIED);
        }
        return handle_terra_request(request, || terra_local_dir(&credential_dir()?));
    }
    let dir = credential_dir()?;
    match request {
        Request::Read { provider } => {
            let name = record_name(&provider).ok_or("Invalid provider identifier")?;
            Ok(load_record(&dir, &name)?.map_or(Value::Null, |record| record.credential))
        }
        Request::List {} => list_records(&dir),
        Request::Remove { provider } => remove_record(&dir, &provider),
        Request::ClaudeAccess {} => claude_access(),
        Request::Write {
            provider,
            credential,
        } => {
            let name = record_name(&provider).ok_or("Invalid provider identifier")?;
            if !valid_credential(&credential) {
                return Err("Credential must be an object with type api_key or oauth");
            }
            save_record(
                &dir,
                &name,
                Record {
                    provider_id: provider,
                    credential,
                },
            )?;
            Ok(Value::Null)
        }
    }
}

// Claude Code keeps its sign-in in `.credentials.json`. Only the short-lived access token leaves
// this PC; the refresh token stays, and Claude Code on Windows renews the sign-in.
fn claude_access() -> VaultResult<Value> {
    let dir = std::env::var_os("CLAUDE_CONFIG_DIR")
        .map(PathBuf::from)
        .or_else(|| std::env::home_dir().map(|home| home.join(".claude")))
        .ok_or(READ_ERROR)?;
    let bytes = match fs::read(dir.join(".credentials.json")) {
        Ok(bytes) if bytes.len() <= MAX_RECORD_BYTES => bytes,
        Ok(_) => return Err(INVALID_RECORD),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Value::Null),
        Err(_) => return Err(READ_ERROR),
    };
    let file: Value = serde_json::from_slice(&bytes).map_err(|_| INVALID_RECORD)?;
    let oauth = &file["claudeAiOauth"];
    Ok(
        match (oauth["accessToken"].as_str(), oauth["expiresAt"].as_u64()) {
            (Some(token), Some(expires_at)) if !token.is_empty() => {
                json!({ "token": token, "expiresAt": expires_at })
            }
            _ => Value::Null,
        },
    )
}

fn credential_dir() -> VaultResult<PathBuf> {
    let dir = PathBuf::from(std::env::var_os("ARMETIQ_CREDENTIAL_DIR").ok_or(INVALID_DIR)?);
    let Some(Component::Prefix(prefix)) = dir.components().next() else {
        return Err(INVALID_DIR);
    };
    if !dir.is_absolute()
        || !matches!(
            prefix.kind(),
            Prefix::Disk(_) | Prefix::VerbatimDisk(_) | Prefix::UNC(..) | Prefix::VerbatimUNC(..)
        )
    {
        return Err(INVALID_DIR);
    }
    Ok(dir)
}

pub(crate) fn terra_local_dir(dir: &Path) -> VaultResult<PathBuf> {
    const INVALID: &str =
        "The benchmark vault bridge requires existing local Windows directories without links";
    let Some(Component::Prefix(prefix)) = dir.components().next() else {
        return Err(INVALID);
    };
    if !dir.is_absolute()
        || !matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_))
        || dir.parent().is_none()
        || dir
            .components()
            .any(|part| matches!(part, Component::ParentDir))
    {
        return Err(INVALID);
    }
    for ancestor in dir.ancestors().filter(|path| path.parent().is_some()) {
        let metadata = fs::symlink_metadata(ancestor).map_err(|_| INVALID)?;
        if !metadata.is_dir() || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(INVALID);
        }
    }
    let canonical = fs::canonicalize(dir).map_err(|_| INVALID)?;
    if !matches!(canonical.components().next(), Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
    {
        return Err(INVALID);
    }
    Ok(canonical)
}

fn handle_terra_request(
    request: Request,
    dir: impl FnOnce() -> VaultResult<PathBuf>,
) -> VaultResult<Value> {
    let list = match request {
        Request::List {} => true,
        Request::Read { provider } if provider == TERRA_PROVIDER => false,
        _ => return Err(TERRA_DENIED),
    };
    let dir = dir()?;
    let name = record_name(TERRA_PROVIDER).ok_or(INVALID_RECORD)?;
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|duration| u64::try_from(duration.as_millis()).ok())
        .ok_or("Could not check the benchmark credential expiration")?;
    let credential =
        load_record(&dir, &name)?.and_then(|record| terra_access(&record.credential, now));
    if list {
        Ok(if credential.is_some() {
            json!([{ "providerId": TERRA_PROVIDER, "type": "oauth" }])
        } else {
            json!([])
        })
    } else {
        Ok(credential.unwrap_or(Value::Null))
    }
}

fn terra_access(credential: &Value, now_ms: u64) -> Option<Value> {
    let access = credential.get("access")?.as_str()?;
    let refresh = credential.get("refresh")?.as_str()?;
    let expires = credential.get("expires")?.as_u64()?;
    if credential.get("type")?.as_str()? != "oauth"
        || access.is_empty()
        || access == refresh
        || access.chars().any(|c| c.is_control() || c.is_whitespace())
        || expires > (1_u64 << 53) - 1
        || expires.saturating_sub(now_ms) <= TERRA_MIN_VALIDITY_MS
    {
        return None;
    }
    // Pi resolves an unexpired Codex OAuth record using only `access`.
    Some(json!({ "type": "oauth", "access": access, "expires": expires }))
}

fn record_name(provider: &str) -> Option<String> {
    let (first, rest) = provider.as_bytes().split_first()?;
    if provider.len() > 64
        || !first.is_ascii_alphanumeric()
        || !rest
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        return None;
    }
    Some(format!("{:x}{RECORD_SUFFIX}", Sha256::digest(provider)))
}

fn valid_credential(credential: &Value) -> bool {
    matches!(
        credential.get("type").and_then(Value::as_str),
        Some("api_key" | "oauth")
    )
}

fn load_record(dir: &Path, name: &str) -> VaultResult<Option<Record>> {
    let path = dir.join(name);
    match fs::symlink_metadata(&path) {
        Ok(meta) if meta.is_file() => {}
        Ok(_) => return Err(INVALID_RECORD),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(READ_ERROR),
    }
    let mut bytes = Vec::new();
    File::open(path)
        .and_then(|file| {
            file.take((MAX_RECORD_BYTES + 1) as u64)
                .read_to_end(&mut bytes)
        })
        .map_err(|_| READ_ERROR)?;
    if bytes.is_empty() || bytes.len() > MAX_RECORD_BYTES {
        return Err(INVALID_RECORD);
    }
    let plain = dpapi(&mut bytes, false)?;
    let record: Record = serde_json::from_slice(plain.as_bytes()).map_err(|_| INVALID_RECORD)?;
    if record_name(&record.provider_id).as_deref() != Some(name)
        || !valid_credential(&record.credential)
    {
        return Err(INVALID_RECORD);
    }
    Ok(Some(record))
}

fn list_records(dir: &Path) -> VaultResult<Value> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(json!([])),
        Err(_) => return Err(READ_ERROR),
    };
    let mut records = Vec::new();
    for entry in entries {
        let name = entry.map_err(|_| READ_ERROR)?.file_name();
        let Some((name, hash)) = name
            .to_str()
            .and_then(|name| Some((name, name.strip_suffix(RECORD_SUFFIX)?)))
        else {
            continue;
        };
        if hash.len() == 64
            && hash.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
            && let Some(record) = load_record(dir, name)?
        {
            records.push(
                json!({ "providerId": record.provider_id, "type": record.credential["type"] }),
            );
        }
    }
    records.sort_unstable_by(|a, b| a["providerId"].as_str().cmp(&b["providerId"].as_str()));
    Ok(Value::Array(records))
}

fn remove_record(dir: &Path, provider: &str) -> VaultResult<Value> {
    let name = record_name(provider).ok_or("Invalid provider identifier")?;
    match fs::remove_file(dir.join(name)) {
        Ok(()) => Ok(Value::Null),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Value::Null),
        Err(_) => Err("Could not remove the managed credential"),
    }
}

fn save_record(dir: &Path, name: &str, record: Record) -> VaultResult<()> {
    let mut plain = serde_json::to_vec(&record).map_err(|_| WRITE_ERROR)?;
    let cipher = dpapi(&mut plain, true)?;
    fs::create_dir_all(dir).map_err(|_| WRITE_ERROR)?;
    let dir = fs::canonicalize(dir).map_err(|_| WRITE_ERROR)?;
    // Stage only ciphertext on the same filesystem, then replace without unlinking the old record.
    let mut temp = NamedTempFile::new_in(&dir).map_err(|_| WRITE_ERROR)?;
    temp.write_all(cipher.as_bytes()).map_err(|_| WRITE_ERROR)?;
    temp.as_file().sync_all().map_err(|_| WRITE_ERROR)?;
    temp.persist(dir.join(name)).map_err(|_| WRITE_ERROR)?;
    Ok(())
}

struct DpapiBlob(CRYPT_INTEGER_BLOB);

impl DpapiBlob {
    fn as_bytes(&self) -> &[u8] {
        // dpapi returns this wrapper only for a successful, non-null, bounded output blob.
        unsafe { slice::from_raw_parts(self.0.pbData, self.0.cbData as usize) }
    }
}

impl Drop for DpapiBlob {
    fn drop(&mut self) {
        if !self.0.pbData.is_null() {
            // DPAPI allocates its output with LocalAlloc.
            unsafe { LocalFree(self.0.pbData.cast()) };
        }
    }
}

fn dpapi(bytes: &mut [u8], protect: bool) -> VaultResult<DpapiBlob> {
    if bytes.len() > MAX_RECORD_BYTES {
        return Err("Credential vault record too large");
    }
    let input = CRYPT_INTEGER_BLOB {
        cbData: bytes.len() as u32,
        pbData: bytes.as_mut_ptr(),
    };
    let mut output = DpapiBlob(CRYPT_INTEGER_BLOB::default());
    // Input and output blobs live for the call; no prompts or machine-scope flag are used.
    let result = unsafe {
        if protect {
            CryptProtectData(
                &input,
                null(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output.0,
            )
        } else {
            CryptUnprotectData(
                &input,
                null_mut(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output.0,
            )
        }
    };
    if result == 0 || output.0.pbData.is_null() {
        return Err(if protect {
            "Could not protect credential"
        } else {
            "Could not unprotect credential"
        });
    }
    if output.0.cbData as usize > MAX_RECORD_BYTES {
        return Err("Credential vault record too large");
    }
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn terra_vault_only_lists_and_reads_access_only_codex_oauth() {
        let temp = tempfile::tempdir().unwrap();
        let dir = || Ok(temp.path().to_path_buf());
        let read = || Request::Read {
            provider: TERRA_PROVIDER.into(),
        };
        for request in [
            Request::Read {
                provider: "anthropic".into(),
            },
            Request::ClaudeAccess {},
            Request::Write {
                provider: TERRA_PROVIDER.into(),
                credential: json!({}),
            },
        ] {
            assert_eq!(
                handle_terra_request(request, || panic!("vault accessed")),
                Err(TERRA_DENIED)
            );
        }
        assert_eq!(
            handle_terra_request(Request::List {}, dir).unwrap(),
            json!([])
        );
        assert_eq!(handle_terra_request(read(), dir).unwrap(), Value::Null);
        let name = record_name(TERRA_PROVIDER).unwrap();
        let expires = u64::try_from(
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_millis(),
        )
        .unwrap()
            + 2 * TERRA_MIN_VALIDITY_MS;
        save_record(temp.path(), &name, Record {
            provider_id: TERRA_PROVIDER.into(),
            credential: json!({ "type": "oauth", "access": "fake-access", "refresh": "fake-refresh", "expires": expires, "accountId": "fake-account" }),
        }).unwrap();
        assert_eq!(
            handle_terra_request(Request::List {}, dir).unwrap(),
            json!([{ "providerId": TERRA_PROVIDER, "type": "oauth" }])
        );
        assert_eq!(
            handle_terra_request(read(), dir).unwrap(),
            json!({ "type": "oauth", "access": "fake-access", "expires": expires })
        );
    }

    #[test]
    fn terra_access_fails_closed_for_near_expiry_and_wrong_credential_types() {
        let expires = 1_000_000;
        let oauth = json!({ "type": "oauth", "access": "fake-access", "refresh": "fake-refresh", "expires": expires });
        assert!(terra_access(&oauth, expires - TERRA_MIN_VALIDITY_MS).is_none());
        assert!(terra_access(&oauth, expires + 1).is_none());
        assert!(terra_access(&json!({ "type": "api_key", "key": "fake-key" }), 0).is_none());
        assert!(terra_access(&json!({ "type": "oauth", "access": "fake-refresh", "refresh": "fake-refresh", "expires": expires }), 0).is_none());
    }
}
