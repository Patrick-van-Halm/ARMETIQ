#![cfg(windows)]

use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf, Prefix};
use std::ptr::{null, null_mut};
use std::slice;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tempfile::NamedTempFile;
use windows_sys::Win32::Foundation::LocalFree;
use windows_sys::Win32::Security::Cryptography::{
    CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
};

const MAX_REQUEST_BYTES: usize = 256 * 1024;
const MAX_RECORD_BYTES: usize = 512 * 1024;
const RECORD_SUFFIX: &str = ".dpapi";
const INVALID_DIR: &str = "ARMETIQ_CREDENTIAL_DIR must name an absolute filesystem directory";
const READ_ERROR: &str = "Could not read credential vault";
const WRITE_ERROR: &str = "Could not write credential vault";
const INVALID_RECORD: &str = "Invalid credential vault record";

type VaultResult<T> = Result<T, &'static str>;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
enum Request {
    Read { provider: String },
    List {},
    Write { provider: String, credential: Value },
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
    let dir = credential_dir()?;
    match request {
        Request::Read { provider } => {
            let name = record_name(&provider).ok_or("Invalid provider identifier")?;
            Ok(load_record(&dir, &name)?.map_or(Value::Null, |record| record.credential))
        }
        Request::List {} => list_records(&dir),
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
