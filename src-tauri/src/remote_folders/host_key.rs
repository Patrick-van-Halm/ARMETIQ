use base64::{
    Engine as _,
    engine::general_purpose::{STANDARD, STANDARD_NO_PAD},
};
use russh::{client, keys::PublicKeyOrCertificate};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{sync::Arc, time::Duration};
use tauri::AppHandle;

use super::{
    credentials, ssh_account,
    trust::{Trust, UNTRUSTED},
    validate_ssh,
};
use crate::{run_blocking, session_store::app_data};

#[derive(Debug)]
struct HostKey {
    algorithm: String,
    encoded: String,
}

impl HostKey {
    fn fingerprint(&self) -> Result<String, String> {
        let bytes = STANDARD
            .decode(&self.encoded)
            .or_else(|_| STANDARD_NO_PAD.decode(&self.encoded))
            .map_err(|_| "The server returned an invalid host key.")?;
        Ok(format!(
            "SHA256:{}",
            STANDARD_NO_PAD.encode(Sha256::digest(bytes))
        ))
    }
}

#[derive(Debug)]
enum Discovery {
    Key(HostKey),
    Transport(russh::Error),
    InvalidKey,
}

impl From<russh::Error> for Discovery {
    fn from(error: russh::Error) -> Self {
        Self::Transport(error)
    }
}

struct DiscoverKey;

impl client::Handler for DiscoverKey {
    type Error = Discovery;

    async fn check_server_key(
        &mut self,
        key: &PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        let PublicKeyOrCertificate::PublicKey { key, .. } = key else {
            return Err(Discovery::InvalidKey);
        };
        let encoded = key.to_openssh().map_err(|_| Discovery::InvalidKey)?;
        let mut fields = encoded.split_ascii_whitespace();
        let algorithm = fields.next().ok_or(Discovery::InvalidKey)?.to_owned();
        let encoded = fields.next().ok_or(Discovery::InvalidKey)?.to_owned();
        // Never continue to authentication in a host-key probe.
        Err(Discovery::Key(HostKey { algorithm, encoded }))
    }
}

async fn discover(host: &str, port: u16) -> Result<HostKey, String> {
    match tokio::time::timeout(
        Duration::from_secs(8),
        client::connect(
            Arc::new(client::Config::default()),
            (host, port),
            DiscoverKey,
        ),
    )
    .await
    {
        Ok(Err(Discovery::Key(key))) => Ok(key),
        Ok(Err(Discovery::Transport(error))) => Err(format!(
            "Could not read the host key from {host}:{port}: {error}"
        )),
        Ok(_) => Err(format!(
            "{host}:{port} did not provide a supported SSH host key."
        )),
        Err(_) => Err(format!(
            "Reading the host key from {host}:{port} timed out. Check the host, port, and network."
        )),
    }
}

#[derive(Serialize)]
pub(crate) struct HostFingerprint {
    algorithm: String,
    fingerprint: String,
}

#[tauri::command]
pub(crate) async fn inspect_ssh_host(
    app: AppHandle,
    host: String,
    port: u16,
    user: String,
    request_id: Option<String>,
) -> Result<Option<HostFingerprint>, String> {
    validate_ssh(&host, port, &user)?;
    let request = super::requests::Request::start(request_id)?;
    let dir = app_data(&app)?.join("ssh");
    let known = {
        let dir = dir.clone();
        let host = host.clone();
        run_blocking(move || Trust::open(&dir, false)?.has_entries(&host, port)).await?
    };
    // Already enrolled hosts use strict verification during authentication.
    // OpenSSH can then negotiate a different already-known key or a host certificate.
    if known {
        return Ok(None);
    }
    let key = match request.as_ref() {
        Some(request) => tokio::select! {
            result = discover(&host, port) => result?,
            () = request.cancelled() => return Err(crate::remote_server::connecting::CANCELLED.into()),
        },
        None => discover(&host, port).await?,
    };
    run_blocking(move || {
        let trust = Trust::open(&dir, false)?;
        match trust.verify(&host, port, &key.algorithm, &key.encoded) {
            Ok(()) => Ok(None),
            Err(error) if error == UNTRUSTED => Ok(Some(HostFingerprint {
                fingerprint: key.fingerprint()?,
                algorithm: key.algorithm,
            })),
            Err(error) => Err(format!("{host}:{port}: {error}")),
        }
    })
    .await
}

#[tauri::command]
pub(crate) async fn trust_ssh_host(
    app: AppHandle,
    host: String,
    port: u16,
    user: String,
    fingerprint: String,
) -> Result<(), String> {
    validate_ssh(&host, port, &user)?;
    let key = discover(&host, port).await?;
    if key.fingerprint()? != fingerprint {
        return Err(format!(
            "The key for {host}:{port} changed after it was shown. Verify the server’s fingerprint before trying again."
        ));
    }
    let dir = app_data(&app)?.join("ssh");
    run_blocking(move || Trust::open(&dir, true)?.verify(&host, port, &key.algorithm, &key.encoded))
        .await
}

#[tauri::command]
pub(crate) async fn forget_ssh_password(
    host: String,
    port: u16,
    user: String,
) -> Result<(), String> {
    validate_ssh(&host, port, &user)?;
    run_blocking(move || credentials::update(&ssh_account(&host, port, &user), None)).await
}
