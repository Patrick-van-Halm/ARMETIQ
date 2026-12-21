use std::{
    collections::HashMap,
    io::{self, BufReader, Write},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};

use serde_json::{Value, json};
use tauri::{AppHandle, Emitter};

use crate::{
    external_link::open_https,
    iterative_prompt::{Attempt, Validation},
    prompt_image::PromptImage,
    remote_server::{EngineChild, EngineStdin},
};

mod auth;
mod engine_log;
mod settings;

pub use settings::SettingsSession;

use crate::rpc_records::read_records;
use auth::{auth_notice, finish_auth};

pub const MAX_PROMPT_BYTES: usize = 256 * 1024;

const HISTORY_COMMAND: &str = "/armetiq-history";
const HISTORY_REQUEST_PREFIX: &str = "armetiq-history-";
const HISTORY_NOTICE: &str = "armetiq-history:";
const SETTINGS_REQUEST: &str = "armetiq-settings-";
const STATS_REQUEST: &str = "armetiq-session-stats";
const AUTH_REQUEST: &str = "armetiq-connect";
const AUTH_CANCEL_REQUEST: &str = "armetiq-cancel-auth";
const AUTH_NOTICE: &str = "armetiq-auth:";
const AUTH_SECRET: &str = "armetiq-auth-secret:";
const PROVIDERS_REQUEST: &str = "armetiq-providers";
const RECALL_REQUEST: &str = "armetiq-recall-";
const PROVIDERS_NOTICE: &str = "armetiq-providers:";
const ULTRAFAST_NOTICE: &str = "armetiq-ultrafast:";
const CONTEXT_LIMIT_NOTICE: &str = "armetiq-context-limit:";
const USAGE_NOTICE: &str = "armetiq-usage:";
const USAGE_REPLY: &str = "armetiq-usage-reply:";
const AGENT_NOTICE: &str = "armetiq-agent:";
const ACTIVE_PROVIDER_NOTICE: &str = "armetiq-active-provider:";

#[derive(Default)]
struct Connection {
    skills: Vec<crate::prompt_targets::SkillCommand>,
    closed: bool,
    ready: bool,
    startup_started: Option<Instant>,
    busy: bool,
    compacting: bool,
    validation: Option<Validation>,
    history_request: Option<String>,
    configuring: bool,
    authenticating: bool,
    auth_url: Option<String>,
    auth_step: Option<Value>,
    auth_progress: Option<Value>,
    pending: Option<(String, mpsc::Sender<Result<Value, String>>)>,
    active_provider: String,
    usage_updates: HashMap<String, Value>,
    dialogs: HashMap<String, Dialog>,
}

struct Dialog {
    request: Value,
    deadline: Option<Instant>,
}

impl Connection {
    fn take_settings_reply(&mut self, id: &str) -> Option<mpsc::Sender<Result<Value, String>>> {
        if self.pending.as_ref()?.0 != id {
            return None;
        }
        self.pending.take().map(|(_, reply)| reply)
    }

    fn needs_agent_restart(&self, remote: bool, providers: &[&str]) -> bool {
        remote && providers.contains(&self.active_provider.as_str())
    }

    fn idle_for_restart(&mut self) -> bool {
        self.discard_expired_dialogs();
        !self.closed
            && self.ready
            && !self.busy
            && !self.compacting
            && !self.configuring
            && !self.authenticating
            && self.dialogs.is_empty()
    }

    fn discard_expired_dialogs(&mut self) {
        let now = Instant::now();
        self.dialogs
            .retain(|_, dialog| dialog.deadline.is_none_or(|deadline| now < deadline));
    }
}

#[derive(Clone, Copy)]
enum LaunchMode {
    Active,
    OneOff,
    Spare,
    Restart,
}

impl LaunchMode {
    fn new(spare: bool) -> Self {
        if spare { Self::Spare } else { Self::Active }
    }
}

pub struct PiProcess {
    engine_id: String,
    child: EngineChild,
    stdin: Arc<Mutex<Option<EngineStdin>>>,
    connection: Arc<Mutex<Connection>>,
    retired: Arc<AtomicBool>,
    speed: Arc<tempfile::TempDir>,
    speed_file: PathBuf,
    stack_manifest: Option<PathBuf>,
}

impl PiProcess {
    pub fn start(
        executable: &Path,
        workspace_session: Option<(&Path, &Path, bool, &Path)>,
        app: AppHandle,
        process_id: String,
        muted: bool,
    ) -> Result<Self, String> {
        Self::spawn(
            executable,
            workspace_session,
            app,
            process_id,
            LaunchMode::new(muted),
            None,
        )
    }

    pub fn start_one_off(
        executable: &Path,
        app: AppHandle,
        process_id: String,
    ) -> Result<Self, String> {
        Self::spawn(executable, None, app, process_id, LaunchMode::OneOff, None)
    }

    // The stack session caller supplies the manifest and native helper dispatch.
    pub fn start_stack(
        executable: &Path,
        workspace_session: (&Path, &Path, bool, &Path),
        app: AppHandle,
        process_id: String,
        manifest: &Path,
        muted: bool,
    ) -> Result<Self, String> {
        let manifest = std::fs::canonicalize(manifest)
            .map_err(|err| format!("Could not locate the stack manifest: {err}"))?;
        Self::spawn(
            executable,
            Some(workspace_session),
            app,
            process_id,
            LaunchMode::new(muted),
            Some(manifest),
        )
    }

    fn spawn(
        executable: &Path,
        workspace_session: Option<(&Path, &Path, bool, &Path)>,
        app: AppHandle,
        process_id: String,
        mode: LaunchMode,
        stack_manifest: Option<PathBuf>,
    ) -> Result<Self, String> {
        let app_data = crate::app_data(&app)?;
        let scratch = app_data.join("scratch");
        std::fs::create_dir_all(&scratch)
            .map_err(|err| format!("Could not prepare engine scratch directory: {err}"))?;
        let speed = tempfile::Builder::new()
            .prefix("armetiq-pi-")
            .tempdir_in(scratch)
            .map_err(|err| format!("Could not prepare model controls: {err}"))?;
        let speed_file = match workspace_session {
            Some((_, session_dir, _, _)) => session_dir.join("model-speed.json"),
            None => speed.path().join("preference.json"),
        };
        let cmd = crate::pi_command::build(
            executable,
            workspace_session,
            &app,
            stack_manifest.as_deref(),
            speed.path(),
            &speed_file,
            matches!(mode, LaunchMode::OneOff),
        )?;
        let active = matches!(mode, LaunchMode::Active | LaunchMode::OneOff);
        let startup_started = active.then(Instant::now);
        let (mut child, mut stdin, stdout, stderr) = crate::remote_server::spawn_engine(
            &app_data,
            cmd,
            workspace_session.map(|(cwd, ..)| cwd),
            speed.path(),
        )?;
        let stderr_tail = stderr.map(engine_log::capture);
        let transcript_dir = workspace_session.map(|(_, dir, ..)| dir.to_path_buf());
        // A spare can load its workspace without projecting history until it is opened.
        let history_request = if matches!(mode, LaunchMode::Spare) {
            None
        } else {
            let (id, command) = history_request();
            if let Err(err) = send(&mut stdin, &command) {
                child.stop();
                return Err(err);
            }
            Some(id)
        };
        let connection = Arc::new(Mutex::new(Connection {
            history_request,
            startup_started,
            ..Connection::default()
        }));
        let retired = Arc::new(AtomicBool::new(!active));
        let reader_state = connection.clone();
        let reader_retired = retired.clone();
        let stdin = Arc::new(Mutex::new(Some(stdin)));
        let reader_stdin = stdin.clone();
        let engine_id = uuid::Uuid::new_v4().to_string();
        let reader_engine_id = engine_id.clone();
        thread::spawn(move || {
            let refresh_stats = || {
                let _ = write_command(
                    &reader_stdin,
                    &json!({"type": "get_session_stats", "id": STATS_REQUEST}),
                );
            };
            let emit = |event: Value| {
                if !reader_retired.load(Ordering::Acquire) {
                    let _ = app.emit_to(
                        "main",
                        "pi-event",
                        json!({"processId": process_id, "engineId": reader_engine_id, "event": event}),
                    );
                }
            };
            // Read only stdout as RPC. Stderr can contain provider or extension secrets.
            let result = read_records(BufReader::new(stdout), |mut record| {
                let mut state = lock(&reader_state).map_err(io::Error::other)?;
                if string(&record, "type") == "extension_ui_request" {
                    if string(&record, "method") == "input"
                        && let Some(payload) = string(&record, "title").strip_prefix("armetiq-mcp:")
                    {
                        let request = serde_json::from_str::<Value>(payload);
                        let id = record["id"].clone();
                        let stdin = reader_stdin.clone();
                        let app = app.clone();
                        let dir = transcript_dir.clone();
                        let retired = reader_retired.clone();
                        let running = state.busy;
                        tauri::async_runtime::spawn_blocking(move || {
                            let result = if !running || retired.load(Ordering::Acquire) {
                                Err("No active ARMETIQ run.".to_string())
                            } else if let Ok(mut request @ Value::Object(_)) = request {
                                let args = request["arguments"].take();
                                let name = string(&request, "name");
                                if name.starts_with("session_") {
                                    crate::armetiq_sessions::call(dir.as_deref(), name, args)
                                } else {
                                    crate::armetiq_settings::call(
                                        &app,
                                        name,
                                        args,
                                        &request["catalog"],
                                    )
                                }
                            } else {
                                Err("Invalid ARMETIQ request.".to_string())
                            };
                            let reply = match result {
                                Ok(value) => json!({"result": value}),
                                Err(error) => json!({"error": error}),
                            };
                            let _ = write_command(
                                &stdin,
                                &json!({
                                    "type": "extension_ui_response", "id": id, "value": reply.to_string()
                                }),
                            );
                        });
                        return Ok(());
                    }
                    if string(&record, "method") == "notify"
                        && let Some(payload) =
                            string(&record, "message").strip_prefix(HISTORY_NOTICE)
                    {
                        if let Some((id, body)) = payload.split_once(':')
                            && state.history_request.as_deref() == Some(id)
                        {
                            let frame = serde_json::from_str(body)?;
                            match frame {
                                Value::Array(messages) => {
                                    emit(json!({"type": "host_history", "messages": messages}));
                                }
                                Value::Object(mut done) => {
                                    let Some(Value::Array(updates)) = done.remove("updates") else {
                                        return Err(io::Error::other("Invalid history replay."));
                                    };
                                    state.history_request = None;
                                    emit_ready(&mut state, &emit);
                                    refresh_stats();
                                    if state.busy {
                                        for update in updates {
                                            emit(
                                                json!({"type": "message_update", "assistantMessageEvent": update, "replayed": true}),
                                            );
                                        }
                                    }
                                }
                                _ => return Err(io::Error::other("Invalid history replay.")),
                            }
                        }
                        return Ok(());
                    }
                    if let Some(provider) =
                        string(&record, "message").strip_prefix(ACTIVE_PROVIDER_NOTICE)
                    {
                        if provider.len() <= 512 {
                            state.active_provider = provider.to_owned();
                        }
                        return Ok(());
                    }
                    // An ACP agent is needed but not ready; install or update it.
                    if let Some(id) = string(&record, "message").strip_prefix(AGENT_NOTICE) {
                        crate::updates::want_agent(&app, id);
                        return Ok(());
                    }
                    let message = string(&record, "message");
                    if let Some(payload) = message.strip_prefix(USAGE_NOTICE) {
                        if let Ok(update) = serde_json::from_str::<Value>(payload)
                            && let Some(provider) = update.get("provider").and_then(Value::as_str)
                        {
                            state
                                .usage_updates
                                .insert(provider.to_owned(), update.clone());
                            let _ = app.emit_to(
                                "main",
                                "provider-usage",
                                json!({"processId": process_id, "update": update}),
                            );
                        }
                        return Ok(());
                    }
                    if let Some(payload) = message
                        .strip_prefix(PROVIDERS_NOTICE)
                        .or_else(|| message.strip_prefix(ULTRAFAST_NOTICE))
                        .or_else(|| message.strip_prefix(CONTEXT_LIMIT_NOTICE))
                        .or_else(|| message.strip_prefix(USAGE_REPLY))
                    {
                        if let Some((id, body)) = payload.split_once(':')
                            && let Some(reply) = state.take_settings_reply(id)
                        {
                            let _ = reply.send(
                                serde_json::from_str(body)
                                    .map_err(|_| "The Pi extension response is invalid.".into()),
                            );
                        }
                        return Ok(());
                    }
                    if let Some(payload) = string(&record, "message").strip_prefix(AUTH_NOTICE) {
                        if state.authenticating
                            && let Some(event) = auth_notice(&mut state, payload)
                        {
                            emit(event);
                        }
                        return Ok(());
                    }
                    if string(&record, "method") == "input"
                        && let Some(title) = string(&record, "title").strip_prefix(AUTH_SECRET)
                    {
                        if !state.authenticating {
                            return Ok(());
                        }
                        record["title"] = json!(title);
                        record["secret"] = json!(true);
                    }
                }
                let (kind, command) = (string(&record, "type"), string(&record, "command"));
                if kind == "response" && string(&record, "id") == STATS_REQUEST {
                    let data = record
                        .get("data")
                        .filter(|_| record["success"] == true)
                        .unwrap_or(&Value::Null);
                    emit(json!({
                        "type": "host_token_usage",
                        "tokens": data["tokens"]["total"].as_u64(),
                        "contextTokens": data["contextUsage"]["tokens"].as_u64(),
                    }));
                    return Ok(());
                }
                if state.ready && matches!(kind, "turn_end" | "compaction_end" | "agent_settled") {
                    refresh_stats();
                }
                if kind == "response"
                    && matches!(string(&record, "id"), AUTH_REQUEST | AUTH_CANCEL_REQUEST)
                {
                    if state.authenticating
                        && (record["success"] != true || record["data"]["disposition"] != "handled")
                    {
                        emit(finish_auth(
                            &mut state,
                            false,
                            "Could not start provider sign-in.",
                        ));
                    }
                    return Ok(());
                }
                if kind == "response" && string(&record, "id").starts_with(SETTINGS_REQUEST) {
                    if command == "prompt"
                        && record["success"] == true
                        && record["data"]["disposition"] == "handled"
                    {
                        return Ok(());
                    }
                    if let Some(reply) = state.take_settings_reply(string(&record, "id")) {
                        let _ = reply.send(if record["success"] == true {
                            record
                                .get("data")
                                .cloned()
                                .ok_or_else(|| "No model settings were returned.".into())
                                .or_else(|err| {
                                    if command == "set_thinking_level" {
                                        Ok(Value::Null)
                                    } else {
                                        Err(err)
                                    }
                                })
                        } else {
                            Err(record["error"]
                                .as_str()
                                .unwrap_or("The model request was rejected.")
                                .to_owned())
                        });
                    }
                    return Ok(());
                }
                if kind == "response" && string(&record, "id").starts_with(HISTORY_REQUEST_PREFIX) {
                    if state.history_request.as_deref() == record["id"].as_str() {
                        state.history_request = None;
                        state.closed = true;
                        emit(
                            json!({"type": "host_error", "message": "The Pi engine could not load this session."}),
                        );
                    }
                    return Ok(());
                }
                match kind {
                    "response" if command == "compact" => state.compacting = false,
                    "agent_start" => state.busy = true,
                    "agent_settled" => {
                        state.busy = false;
                        state.dialogs.clear();
                    }
                    "response"
                        if command == "prompt"
                            && (record["success"] == false
                                || record["data"]["disposition"] == "handled") =>
                    {
                        state.busy = false;
                    }
                    "extension_ui_request"
                        if matches!(
                            string(&record, "method"),
                            "select" | "confirm" | "input" | "editor"
                        ) =>
                    {
                        let id = string(&record, "id");
                        if !id.is_empty() {
                            let deadline = record["timeout"].as_u64().and_then(|ms| {
                                Instant::now().checked_add(Duration::from_millis(ms))
                            });
                            state.dialogs.insert(
                                id.to_owned(),
                                Dialog {
                                    request: record.clone(),
                                    deadline,
                                },
                            );
                        }
                    }
                    _ => {}
                }
                Validation::observe(&mut state.validation, &mut record);
                emit(record);
                Ok(())
            });
            // Read before locking: the tail can take a moment to arrive after stdout closes.
            let stderr = engine_log::tail(stderr_tail.as_ref());
            if let Ok(mut state) = lock(&reader_state) {
                let was_ready = state.ready;
                state.closed = true;
                state.busy = false;
                state.dialogs.clear();
                if let Some((_, reply)) = state.pending.take() {
                    let _ = reply.send(Err(
                        "The Pi engine disconnected while loading model settings.".into(),
                    ));
                }
                let message = match result {
                    Err(error) => format!("The Pi engine connection closed: {error}"),
                    Ok(()) if !was_ready => {
                        "The Pi engine stopped during startup. Check its configuration and try again."
                            .to_owned()
                    }
                    Ok(()) => "The Pi engine disconnected. Reopen the session to continue.".to_owned(),
                };
                // Retired engines were stopped on purpose; their exit needs no record.
                if !reader_retired.load(Ordering::Acquire)
                    && let Some(dir) = &transcript_dir
                {
                    let _ = engine_log::record_exit(dir, &message, &stderr);
                }
                emit(json!({"type": "host_exit", "message": message}));
            }
        });
        Ok(Self {
            engine_id,
            child,
            stdin,
            connection,
            retired,
            speed: Arc::new(speed),
            speed_file,
            stack_manifest,
        })
    }

    pub fn is_open(&self) -> Result<bool, String> {
        Ok(!lock(&self.connection)?.closed)
    }

    pub fn can_close(&self) -> Result<bool, String> {
        let mut state = lock(&self.connection)?;
        Ok(state.closed || state.idle_for_restart())
    }

    /// Local agents read the current manifest at use time; remote versions are set at launch.
    pub(crate) fn needs_agent_restart(&self, data: &Path, providers: Option<&[&str]>) -> bool {
        let remote = self.child.remote_extension_dir().is_some();
        remote
            && lock(&self.connection).is_ok_and(|state| {
                providers.is_none_or(|ids| state.needs_agent_restart(remote, ids))
                    && self
                        .child
                        .stale_agent_pin(data, Some(&state.active_provider))
            })
    }

    pub(crate) fn has_stale_agent_pin(&self, data: &Path) -> bool {
        self.child.stale_agent_pin(data, None)
    }

    /// None means this process is busy; a disconnected process needs no restart.
    pub fn restart_when_idle(
        &mut self,
        executable: &Path,
        workspace_session: Option<(&Path, &Path, bool, &Path)>,
        app: &AppHandle,
        process_id: &str,
        preserve_model: bool,
    ) -> Result<Option<()>, String> {
        {
            let mut state = lock(&self.connection)?;
            if state.closed {
                return Ok(Some(()));
            }
            if !state.idle_for_restart() {
                return Ok(None);
            }
        }

        // Callers hold the host lock, so no user command can reach the idle process during restart.
        let next = Self::spawn(
            executable,
            workspace_session,
            app.clone(),
            process_id.to_owned(),
            LaunchMode::Restart,
            self.stack_manifest.clone(),
        )?;
        if self.speed_file != next.speed_file {
            let profile = crate::model_settings::agents::SESSION_FILE;
            for (from, to) in [
                (self.speed_file.clone(), next.speed_file.clone()),
                (
                    self.speed_file.with_file_name(profile),
                    next.speed_file.with_file_name(profile),
                ),
            ] {
                match std::fs::copy(from, to) {
                    Ok(_) => {}
                    Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                    Err(error) => {
                        return Err(format!(
                            "Could not preserve the session's model settings: {error}"
                        ));
                    }
                }
            }
        }
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut state = lock(&next.connection)?;
        while !state.ready {
            if state.closed || Instant::now() >= deadline {
                return Err("The updated Pi engine did not become ready.".into());
            }
            drop(state);
            thread::sleep(Duration::from_millis(25));
            state = lock(&next.connection)?;
        }
        if state.closed || state.busy || !state.dialogs.is_empty() {
            return Err("The updated Pi engine could not open the session unattended.".into());
        }
        drop(state);
        if preserve_model {
            crate::engine_restart::preserve_model_selection(self, &next)?;
        }
        let mut state = lock(&next.connection)?;
        if !state.idle_for_restart() {
            return Err("The updated Pi engine was no longer idle when switching sessions.".into());
        }
        let mut previous = lock(&self.connection)?;
        if previous.closed {
            return Ok(Some(()));
        }
        if !previous.idle_for_restart() {
            return Ok(None);
        }
        self.retired.store(true, Ordering::Release);
        drop(previous);
        next.retired.store(false, Ordering::Release);
        // Keep the renderer's existing transcript, draft, and unread state under the same ID.
        let _ = app.emit_to(
            "main",
            "pi-event",
            json!({
                "processId": process_id,
                "engineId": next.engine_id,
                "event": {"type": "host_engine_restarted", "previousEngineId": self.engine_id},
            }),
        );
        drop(state);
        *self = next;
        Ok(Some(()))
    }

    /// Shows the session to the renderer again. A muted, pre-started engine starts emitting here.
    pub fn replay_session(&self) -> Result<(), String> {
        let mut state = lock(&self.connection)?;
        // The reader emits under this lock, so no event is lost between unmuting and replaying.
        self.retired.store(false, Ordering::Release);
        if !state.ready && state.history_request.is_some() {
            // The startup replay is still running and reports readiness when it finishes.
            return Ok(());
        }
        let (id, command) = history_request();
        write_command(&self.stdin, &command)?;
        state.history_request = Some(id);
        Ok(())
    }

    pub fn prompt(
        &mut self,
        message: &str,
        steer_id: Option<&str>,
        images: &[PromptImage],
        validation: Option<Attempt>,
    ) -> Result<(), String> {
        let command = message.split_whitespace().next();
        if command == Some(HISTORY_COMMAND)
            || steer_id.is_some_and(|id| id.starts_with(HISTORY_REQUEST_PREFIX))
        {
            return Err("This command is reserved for session history.".into());
        }
        if matches!(
            command,
            Some(
                "/armetiq-connect"
                    | "/armetiq-cancel-auth"
                    | "/armetiq-providers"
                    | "/armetiq-ultrafast"
                    | "/armetiq-usage"
                    | "/armetiq-usage-reset"
            )
        ) {
            return Err("Use the Connect provider button for sign-in.".into());
        }
        let mut state = lock(&self.connection)?;
        if state.closed || !state.ready {
            return Err("The Pi engine isn’t ready. Reopen the session if it disconnected.".into());
        }
        state.discard_expired_dialogs();
        if state.compacting {
            return Err(
                "Wait until the session finishes summarizing before sending a message.".into(),
            );
        }
        if state.configuring || state.authenticating || !state.dialogs.is_empty() {
            return Err("The session is busy or waiting for an answer.".into());
        }
        let expanded = crate::prompt_targets::expand_inline_skills(message, &state.skills)?;
        let message = expanded.as_deref().unwrap_or(message);
        let mut command = if let Some(id) = steer_id {
            if !state.busy {
                return Err("The run already finished. Send this message as a follow-up.".into());
            }
            json!({"type": "steer", "id": id, "message": message})
        } else {
            if state.busy {
                return Err("A run is already active.".into());
            }
            match validation {
                Some(attempt) => json!({"type": "prompt", "message": attempt.prompt(message)}),
                None => json!({"type": "prompt", "message": message}),
            }
        };
        if !images.is_empty() {
            command["images"] = Value::Array(images.iter().map(PromptImage::rpc_content).collect());
        }
        write_command(&self.stdin, &command)?;
        state.validation = validation.map(|_| Validation::default());
        state.busy = true;
        Ok(())
    }

    pub fn cancel_provider_auth(&self) -> Result<(), String> {
        let mut state = lock(&self.connection)?;
        if !state.authenticating {
            return Ok(());
        }
        write_command(
            &self.stdin,
            &json!({"type": "prompt", "id": AUTH_CANCEL_REQUEST, "message": "/armetiq-cancel-auth"}),
        )?;
        for id in state.dialogs.keys() {
            write_command(
                &self.stdin,
                &json!({"type": "extension_ui_response", "id": id, "cancelled": true}),
            )?;
        }
        state.dialogs.clear();
        Ok(())
    }

    pub fn back_provider_auth(&self, stage: &str) -> Result<(), String> {
        if !matches!(stage, "provider" | "method") {
            return Err("This sign-in step is not available.".into());
        }
        let state = lock(&self.connection)?;
        if !state.authenticating {
            return Err("This provider sign-in is no longer active.".into());
        }
        // The extension aborts its open prompt, then reports the step it returned to.
        write_command(
            &self.stdin,
            &json!({"type": "prompt", "id": AUTH_CANCEL_REQUEST, "message": format!("/armetiq-cancel-auth {stage}")}),
        )
    }

    pub fn open_provider_auth_url(&self, url: &str) -> Result<(), String> {
        let state = lock(&self.connection)?;
        if !state.authenticating || state.auth_url.as_deref() != Some(url) {
            return Err("This provider sign-in link is no longer active.".into());
        }
        open_https(url)
    }

    pub fn stop(&mut self) -> Result<(), String> {
        let mut state = lock(&self.connection)?;
        if state.closed {
            return Err("The Pi engine is disconnected.".into());
        }
        // A dialog can be blocking the very operation we want to abort.
        for id in state.dialogs.keys() {
            write_command(
                &self.stdin,
                &json!({"type": "extension_ui_response", "id": id, "cancelled": true}),
            )?;
        }
        state.dialogs.clear();
        // Pi would otherwise run accepted steers after the abort; ARMETIQ requeues them instead.
        write_command(&self.stdin, &json!({"type": "clear_queue"}))?;
        write_command(&self.stdin, &json!({"type": "abort"}))
    }

    /// Pulls undelivered steers out of Pi; the tagged `clear_queue` response reports how many remained.
    pub fn recall_steers(&self, id: &str) -> Result<(), String> {
        if !id.starts_with(RECALL_REQUEST) || id.len() > 96 {
            return Err("Invalid steer request.".into());
        }
        let state = lock(&self.connection)?;
        if state.closed || !state.busy {
            return Err("The run already finished.".into());
        }
        write_command(&self.stdin, &json!({"type": "clear_queue", "id": id}))
    }

    pub fn answer(
        &mut self,
        id: &str,
        value: Option<String>,
        confirmed: Option<bool>,
        cancelled: Option<bool>,
    ) -> Result<(), String> {
        let mut state = lock(&self.connection)?;
        state.discard_expired_dialogs();
        let request = &state
            .dialogs
            .get(id)
            .ok_or("This request is no longer open.")?
            .request;
        let mut response = json!({"type": "extension_ui_response", "id": id});
        if cancelled == Some(true) && value.is_none() && confirmed.is_none() {
            response["cancelled"] = true.into();
        } else if cancelled.is_none() {
            match (string(request, "method"), value, confirmed) {
                ("select", Some(value), None)
                    if request["options"].as_array().is_some_and(|options| {
                        options.iter().any(|choice| choice.as_str() == Some(&value))
                    }) =>
                {
                    response["value"] = value.into()
                }
                ("input" | "editor", Some(value), None) if value.len() <= answer_limit(request) => {
                    response["value"] = value.into()
                }
                ("confirm", None, Some(value)) => response["confirmed"] = value.into(),
                _ => return Err("The answer does not match this request.".into()),
            }
        } else {
            return Err("The answer does not match this request.".into());
        }
        write_command(&self.stdin, &response)?;
        state.dialogs.remove(id);
        Ok(())
    }
}

// An ask request has no question limit, so its combined answers can be much longer.
// A browser screenshot carries up to 4 MiB of base64 PNG plus its JSON wrapper.
fn answer_limit(request: &Value) -> usize {
    let title = string(request, "title");
    if title.starts_with("armetiq-browser:screenshot:") {
        4 * 1024 * 1024 + 1024
    } else if title.starts_with("armetiq-ask:") {
        4 * 1024 * 1024
    } else {
        256 * 1024
    }
}

impl Drop for PiProcess {
    fn drop(&mut self) {
        self.retired.store(true, Ordering::Release);
        if let Ok(mut writer) = self.stdin.lock() {
            writer.take();
        }
        let deadline = Instant::now() + Duration::from_millis(800);
        while Instant::now() < deadline {
            match self.child.has_exited() {
                Ok(true) => return,
                Ok(false) => thread::sleep(Duration::from_millis(20)),
                Err(_) => break,
            }
        }
        self.child.stop();
    }
}

impl PiProcess {
    pub fn compact(&self) -> Result<(), String> {
        let mut state = lock(&self.connection)?;
        if !state.idle_for_restart() {
            return Err("The session must be ready and idle to summarize.".into());
        }
        write_command(&self.stdin, &json!({"type": "compact"}))?;
        state.compacting = true;
        Ok(())
    }
}

fn history_request() -> (String, Value) {
    let id = format!("{HISTORY_REQUEST_PREFIX}{}", uuid::Uuid::new_v4());
    let command = json!({"type": "prompt", "id": id, "message": format!("{HISTORY_COMMAND} {id}")});
    (id, command)
}

fn emit_ready(state: &mut Connection, emit: &impl Fn(Value)) {
    state.ready = true;
    let startup_ms = state
        .startup_started
        .take()
        .map(|started| started.elapsed().as_millis());
    emit(json!({
        "type": "host_ready", "busy": state.busy, "authenticating": state.authenticating,
        "startupMs": startup_ms,
    }));
    for event in [&state.auth_step, &state.auth_progress]
        .into_iter()
        .flatten()
    {
        emit(event.clone());
    }
    state.discard_expired_dialogs();
    for dialog in state.dialogs.values() {
        let mut event = dialog.request.clone();
        if let Some(deadline) = dialog.deadline {
            event["timeout"] = json!(
                deadline
                    .saturating_duration_since(Instant::now())
                    .as_millis()
            );
        }
        emit(event);
    }
}

fn write_command(stdin: &Mutex<Option<EngineStdin>>, command: &Value) -> Result<(), String> {
    let mut writer = stdin
        .lock()
        .map_err(|_| "The Pi engine command stream is unavailable.")?;
    send(
        writer.as_mut().ok_or("The Pi engine is disconnected.")?,
        command,
    )
}

fn send(stdin: &mut dyn Write, command: &Value) -> Result<(), String> {
    let mut line = serde_json::to_vec(command)
        .map_err(|err| format!("Could not encode engine command: {err}"))?;
    line.push(b'\n');
    stdin
        .write_all(&line)
        .and_then(|()| stdin.flush())
        .map_err(|err| format!("Could not send command to the Pi engine: {err}"))
}

fn lock(connection: &Mutex<Connection>) -> Result<MutexGuard<'_, Connection>, String> {
    connection
        .lock()
        .map_err(|_| "The Pi engine connection state is unavailable.".into())
}

fn string<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key].as_str().unwrap_or("")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agent_update_only_restarts_remote_sessions_using_its_provider() {
        let mut state = Connection::default();
        let providers = ["claude-code"];
        assert!(!state.needs_agent_restart(true, &providers));
        state.active_provider = "claude-code".into();
        assert!(state.needs_agent_restart(true, &providers));
        assert!(!state.needs_agent_restart(false, &providers));
        state.active_provider = "openai-codex".into();
        assert!(!state.needs_agent_restart(true, &providers));
    }

    #[test]
    fn only_ask_requests_get_the_larger_answer_limit() {
        assert_eq!(
            answer_limit(&json!({"title": "armetiq-ask:[]"})),
            4 * 1024 * 1024
        );
        assert!(answer_limit(&json!({"title": "armetiq-browser:screenshot:"})) > 4 * 1024 * 1024);
        assert_eq!(answer_limit(&json!({"title": "Enter code"})), 256 * 1024);
    }
}
