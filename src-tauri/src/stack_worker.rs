//! Starts a stack lead through the same ARMETIQ server as a remote workspace session.

use super::{Member, mcp_root, resolve, snapshot};
use crate::{
    external_mcp,
    pi_command::write_coding_tools,
    remote_server::{MCP_SERVERS_ENV, spawn_remote},
    resource_discovery,
    stack_target::Target,
};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    env, fs,
    io::{self, BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::Command,
    thread,
};
use tauri::AppHandle;

const REQUEST_LIMIT: u64 = 1_048_576;

pub(crate) fn prepare_worker(
    app: &AppHandle,
    scratch: &Path,
    checkout: &Path,
    main: &Path,
    trust: &Path,
) -> Result<PathBuf, String> {
    let dir = scratch.join("stack-worker");
    let copy = || -> io::Result<()> {
        fs::create_dir_all(&dir)?;
        for entry in fs::read_dir(scratch)? {
            let entry = entry?;
            let path = entry.path();
            // The SSH relay uploads the entire directory. Keep the stack manifest,
            // session settings and other data out of the worker's bundle.
            if path.extension().is_some_and(|ext| ext == "js")
                || path
                    .file_name()
                    .is_some_and(|name| name == "speed-models.json")
            {
                fs::copy(&path, dir.join(entry.file_name()))?;
            }
        }
        fs::write(dir.join("ask-tool.js"), include_str!("ask-tool.js"))?;
        fs::write(
            dir.join("output-excerpts.js"),
            include_str!("output-excerpts.js"),
        )
    };
    copy().map_err(|err| format!("Could not prepare remote stack tools: {err}"))?;
    write_coding_tools(&dir)?;
    external_mcp::write_extension(&dir)?;
    let (stack, group) = snapshot(checkout, main)?;
    let members = group.map_or(stack.members, |group| group.members);
    // Remote workers upload only stack-worker/. Keep MCP settings and any credentials here.
    let mcp = scratch.join("stack-mcp");
    fs::create_dir_all(&mcp)
        .map_err(|err| format!("Could not prepare stack MCP settings: {err}"))?;
    for member in members {
        let cwd = mcp_root(&member, trust);
        if matches!(member.target, Target::Local) {
            // Use the identical Git top-level path returned by the checkout helper to JS.
            let (Ok(member), Some(cwd)) = (resolve(&member, trust), cwd) else {
                continue;
            };
            resource_discovery::external_mcp(app, Some(&cwd))
                .write_local(app, &mcp_file(&mcp, &member)?)?;
        } else {
            let imports = resource_discovery::external_mcp(app, cwd.as_deref());
            external_mcp::write_remote(app, imports, &mcp_file(&mcp, &member)?)?;
        }
    }
    Ok(dir)
}

fn mcp_file(dir: &Path, member: &Member) -> Result<PathBuf, String> {
    let (scope, digest) = if matches!(member.target, Target::Local) {
        ("local", Sha256::digest(member.path.as_bytes()))
    } else {
        let identity = serde_json::to_vec(&(&member.target, &member.path))
            .map_err(|_| "Could not encode stack MCP checkout identity.")?;
        ("remote", Sha256::digest(identity))
    };
    Ok(dir.join(format!("{scope}-{digest:x}.json")))
}

#[derive(Deserialize)]
struct Launch {
    member: Member,
    args: Vec<String>,
    skills: Vec<PathBuf>,
    #[serde(default)]
    direct: bool,
    conversation_id: Option<String>,
}

fn directory(name: &str) -> Option<PathBuf> {
    env::var_os(name)
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
}

#[cfg(windows)]
fn terra_vault_dir(
    app_data: &Path,
    trust: &Path,
    scratch: &Path,
) -> Result<Option<PathBuf>, String> {
    use crate::credential_vault::{TERRA_VAULT_ENV, terra_local_dir};

    let Some(source) = env::var_os(TERRA_VAULT_ENV) else {
        return Ok(None);
    };
    // WSL can forward Windows launch variables independently of the remote process env.
    if env::var_os("WSLENV").is_some_and(|value| !value.is_empty()) {
        return Err("The benchmark vault bridge requires WSLENV to be unset.".into());
    }
    let source = terra_local_dir(Path::new(&source))?;
    validate_terra_scope(
        app_data,
        trust,
        scratch,
        env::var_os("APPDATA").as_deref().map(Path::new),
        env::var_os("LOCALAPPDATA").as_deref().map(Path::new),
        &source,
    )?;
    Ok(Some(source))
}

#[cfg(windows)]
fn validate_terra_scope(
    app_data: &Path,
    trust: &Path,
    scratch: &Path,
    roaming: Option<&Path>,
    local: Option<&Path>,
    source: &Path,
) -> Result<(), String> {
    use crate::credential_vault::terra_local_dir;

    let app_data = terra_local_dir(app_data)?;
    if roaming.and_then(|path| terra_local_dir(path).ok()).as_ref() != Some(&app_data)
        || local.and_then(|path| terra_local_dir(path).ok()).as_ref() != Some(&app_data)
        || terra_local_dir(trust)? != app_data.join("ssh")
        || terra_local_dir(scratch)? != app_data.join("stack-worker")
        || source.starts_with(&app_data)
        || app_data.starts_with(source)
    {
        return Err(
            "The benchmark vault bridge requires disposable app data and a separate vault.".into(),
        );
    }
    Ok(())
}

fn relay() -> Result<(), String> {
    let trust =
        directory("ARMETIQ_STACK_TRUST_DIR").ok_or("Stack SSH trust directory is unavailable.")?;
    let app_data = trust
        .parent()
        .ok_or("ARMETIQ's data directory is unavailable.")?;
    let scratch =
        directory("ARMETIQ_STACK_WORKER_SCRATCH").ok_or("Remote stack tools are unavailable.")?;

    #[cfg(windows)]
    let terra_vault = terra_vault_dir(app_data, &trust, &scratch)?;
    #[cfg(not(windows))]
    if env::var_os("ARMETIQ_STACK_TERRA_VAULT_DIR").is_some() {
        return Err("The benchmark vault bridge requires a Windows host.".into());
    }

    let mut input = BufReader::new(io::stdin());
    let mut line = Vec::new();
    (&mut input)
        .take(REQUEST_LIMIT)
        .read_until(b'\n', &mut line)
        .map_err(|err| format!("Could not read the stack worker request: {err}"))?;
    if !line.ends_with(b"\n") {
        return Err("The stack worker request is missing or too large.".into());
    }
    let Launch {
        member,
        args,
        skills,
        direct,
        conversation_id,
    } = serde_json::from_slice(&line).map_err(|_| "Invalid stack worker request.")?;
    if matches!(member.target, Target::Local) {
        return Err("Choose a WSL or SSH checkout for the remote stack worker.".into());
    }
    let member = resolve(&member, &trust)?;
    let executable = env::current_exe().map_err(|err| format!("Could not find ARMETIQ: {err}"))?;
    let label = member
        .path
        .rsplit('/')
        .find(|part| !part.is_empty())
        .unwrap_or("/");
    let graph_repo = serde_json::to_string(&(label, &member.target, &member.path))
        .map_err(|err| format!("Could not prepare the worker's Code Graph: {err}"))?;
    let mcp_dir = scratch
        .parent()
        .ok_or("Stack MCP settings directory is unavailable.")?
        .join("stack-mcp");
    let mcp = mcp_file(&mcp_dir, &member)?;
    let mut command = Command::new(&executable);
    #[cfg(windows)]
    if let Some(dir) = terra_vault {
        command.env(crate::credential_vault::TERRA_VAULT_ENV, dir);
    }
    if mcp
        .try_exists()
        .map_err(|err| format!("Could not read stack MCP settings: {err}"))?
    {
        command.env(MCP_SERVERS_ENV, mcp);
    }
    command
        .args(args)
        // The remote launcher replaces this value with the target's installation directory.
        .env("ARMETIQ_PI_INSTALL", &scratch)
        .env("ARMETIQ_SUBAGENT_ROLE", "worker");
    if let Some(id) = conversation_id.and_then(|id| uuid::Uuid::parse_str(&id).ok()) {
        command.env("ARMETIQ_CONVERSATION_ID", id.to_string()).env(
            "ARMETIQ_PROCESS_OWNERS_DIR",
            app_data.join("process-owners"),
        );
    }
    if direct {
        command.env("ARMETIQ_STACK_DIRECT_REMOTE", "1").env(
            "PI_CODING_AGENT_DIR",
            format!("/tmp/armetiq-checkout-{}", uuid::Uuid::new_v4()),
        );
    } else {
        command
            .env("ARMETIQ_VAULT_EXE", &executable)
            .env("ARMETIQ_CREDENTIAL_DIR", app_data.join("credentials"))
            .env("ARMETIQ_GRAPH_HELPER", &executable)
            .env("ARMETIQ_GRAPH_TRUST_DIR", &trust)
            .env("ARMETIQ_GRAPH_REPO", graph_repo)
            .env(
                "ARMETIQ_CONTEXT_LIMITS",
                crate::context_limits::path(app_data),
            )
            .env("ARMETIQ_STACK_NATIVE", "lead");
    }
    // Browser requests reach this PC's in-app browser through the coordinator.
    if cfg!(windows) {
        command.env("ARMETIQ_HOST_BROWSER", "1");
    }
    // WSL reads this PC's store in place; the SSH launcher substitutes its own remote store.
    command.env("ARMETIQ_MEMORY_DIR", app_data.join("memory"));
    if let Some(speed_file) = env::var_os("ARMETIQ_SPEED_FILE") {
        command.env("ARMETIQ_SPEED_FILE", speed_file);
    }
    for (index, path) in skills.into_iter().enumerate() {
        command.env(format!("ARMETIQ_STACK_SKILL_{index}"), path);
    }
    let (mut child, mut to_engine, mut from_engine) =
        spawn_remote(app_data, &command, &member.target, member.path, &scratch)?;

    // Keep the buffered reader: the initial assignment RPC may already follow the launch line.
    thread::spawn(move || {
        let _ = io::copy(&mut input, &mut to_engine);
        // Dropping the remote writer forwards EOF, allowing the Pi engine to shut down.
    });
    let mut output = io::stdout().lock();
    let result = io::copy(&mut from_engine, &mut output).and_then(|_| output.flush());
    if direct || result.is_err() {
        child.stop();
    }
    if let Err(err) = result {
        return Err(format!("Could not relay stack worker output: {err}"));
    }
    Ok(())
}

pub fn run_worker() {
    if let Err(message) = relay() {
        println!(
            "{}",
            serde_json::json!({"type": "armetiq_worker_start_error", "message": message})
        );
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn terra_vault_requires_separate_disposable_app_data() {
        let root = tempfile::tempdir().unwrap();
        let app_data = root.path().join("profile");
        let trust = app_data.join("ssh");
        let scratch = app_data.join("stack-worker");
        let source = root.path().join("authorized-vault");
        for path in [&trust, &scratch, &source] {
            fs::create_dir_all(path).unwrap();
        }
        let root = fs::canonicalize(root.path()).unwrap();
        let source = fs::canonicalize(source).unwrap();
        let normal = Some(app_data.as_path());
        assert!(validate_terra_scope(&app_data, &trust, &scratch, normal, normal, &source).is_ok());
        assert!(validate_terra_scope(&app_data, &trust, &scratch, normal, None, &source).is_err());
        assert!(validate_terra_scope(&app_data, &trust, &source, normal, normal, &source).is_err());
        assert!(validate_terra_scope(&app_data, &trust, &scratch, normal, normal, &root).is_err());
        let nested = fs::canonicalize(&trust).unwrap();
        assert!(
            validate_terra_scope(&app_data, &trust, &scratch, normal, normal, &nested).is_err()
        );
    }
}
