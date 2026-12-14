use super::{
    MAX_OUTPUT, posix_exit_status,
    trust::{TRUST_ERROR, Trust},
};
use russh::{ChannelMsg, Disconnect, client, keys::PublicKeyOrCertificate};
use std::{process::Output, sync::Arc, time::Duration};

const UNKNOWN: &str = "The SSH command outcome is unknown.";

#[derive(Debug)]
struct ConnectError(String);

impl From<russh::Error> for ConnectError {
    fn from(error: russh::Error) -> Self {
        Self(format!(
            "Could not establish a secure SSH connection ({error})."
        ))
    }
}

struct VerifyHost {
    host: String,
    port: u16,
    trust: Trust,
}

impl client::Handler for VerifyHost {
    type Error = ConnectError;

    async fn check_server_key(
        &mut self,
        key: &PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        let PublicKeyOrCertificate::PublicKey { key, .. } = key else {
            return Err(ConnectError(TRUST_ERROR.into()));
        };
        let openssh = key
            .to_openssh()
            .map_err(|_| ConnectError(TRUST_ERROR.into()))?;
        let host = self.host.clone();
        let port = self.port;
        let trust = self.trust.clone();
        tokio::task::spawn_blocking(move || {
            let mut fields = openssh.split_ascii_whitespace();
            let algorithm = fields.next().ok_or(TRUST_ERROR)?;
            let key = fields.next().ok_or(TRUST_ERROR)?;
            trust.verify(&host, port, algorithm, key)
        })
        .await
        .map_err(|_| ConnectError(TRUST_ERROR.into()))?
        .map_err(ConnectError)?;
        Ok(true)
    }
}

pub(super) fn list(
    host: &str,
    port: u16,
    user: &str,
    password: &str,
    command: &str,
    trust: Trust,
    failure: &str,
) -> Result<Vec<u8>, String> {
    let output = run(
        host,
        port,
        user,
        password,
        command,
        trust,
        Duration::from_secs(12),
    )?;
    if !output.status.success() {
        return Err(failure.into());
    }
    Ok(output.stdout)
}

pub(super) fn run(
    host: &str,
    port: u16,
    user: &str,
    password: &str,
    command: &str,
    trust: Trust,
    timeout: Duration,
) -> Result<Output, String> {
    use crate::remote_server::connecting::{cancelable, check_cancelled};
    tauri::async_runtime::block_on(async {
        let request =
            tokio::time::timeout(timeout, fetch(host, port, user, password, command, trust));
        if !cancelable() {
            return request
                .await
                .map_err(|_| "The SSH request timed out. Its outcome is unknown.")?;
        }
        let cancel = async {
            loop {
                check_cancelled()?;
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        };
        tokio::select! {
            result = request => result.map_err(|_| "The SSH request timed out. Its outcome is unknown.")?,
            result = cancel => result,
        }
    })
}

async fn fetch(
    host: &str,
    port: u16,
    user: &str,
    password: &str,
    command: &str,
    trust: Trust,
) -> Result<Output, String> {
    let mut session = client::connect(
        Arc::new(client::Config::default()),
        (host, port),
        VerifyHost {
            host: host.to_owned(),
            port,
            trust,
        },
    )
    .await
    .map_err(|error| error.0)?;
    let result = session
        .authenticate_password(user, password)
        .await
        .map_err(|_| "Could not complete SSH password sign-in.")?;
    if !result.success() {
        return Err("SSH password sign-in failed. Check the user and password, and whether the server allows password sign-in.".into());
    }
    let mut channel = session
        .channel_open_session()
        .await
        .map_err(|_| "Could not open an SSH command session.")?;
    channel.exec(true, command).await.map_err(|_| UNKNOWN)?;
    let mut stdout = Vec::new();
    let mut stderr = Vec::new();
    let mut exit_status = None;
    while let Some(message) = channel.wait().await {
        match message {
            ChannelMsg::Data { data } => append(&mut stdout, &data)?,
            ChannelMsg::ExtendedData { data, ext: 1 } => append(&mut stderr, &data)?,
            ChannelMsg::ExitStatus {
                exit_status: status,
            } if exit_status.is_none() => exit_status = u8::try_from(status).ok(),
            ChannelMsg::ExitStatus { .. } | ChannelMsg::ExitSignal { .. } | ChannelMsg::Failure => {
                return Err(UNKNOWN.into());
            }
            _ => (),
        }
    }
    let _ = session
        .disconnect(Disconnect::ByApplication, "", "en")
        .await;
    Ok(Output {
        status: posix_exit_status(exit_status.ok_or(UNKNOWN)?),
        stdout,
        stderr,
    })
}

fn append(output: &mut Vec<u8>, data: &[u8]) -> Result<(), String> {
    if output.len() + data.len() > MAX_OUTPUT {
        return Err("SSH output exceeded the limit. The outcome is unknown.".into());
    }
    output.extend_from_slice(data);
    Ok(())
}
