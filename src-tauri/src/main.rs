#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(windows)]
mod agent_runtime;
mod api_map;
mod api_map_watch;
mod browser;
mod builtin_skills;
mod code_graph;
mod context_limits;
mod credential_vault;
mod desktop_preferences;
mod engine_restart;
mod external_link;
mod external_mcp;
mod file_explorer;
mod folder_picker;
mod installer;
mod iterative_prompt;
mod mention_sessions;
mod model_settings;
mod pi_command;
mod prompt_image;
mod prompt_targets;
mod remote_folders;
mod remote_server;
mod resource_discovery;
mod rpc_records;
mod runtime;
mod session_history;
mod session_pool;
mod session_store;
mod session_telemetry;
mod stack;
mod stack_git;
mod stack_search;
mod stack_target;
mod subagent;
mod terminal;
mod tool_settings;
mod updates;
mod web_search_keys;
mod workspace;

use std::{
    collections::HashMap,
    fs::{self, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
};

use runtime::PiProcess;
use serde::Serialize;
use session_store::{
    app_data, archive_conversations, archive_marker, archive_session, discard_empty_session_dir,
    is_unused_session_dir, load_sessions, prune_unused_sessions, session_exists,
    session_is_archived, valid_id, workspace_sessions, worktrees_directory,
};
use tauri::{AppHandle, Emitter, Manager, State};

use uuid::Uuid;
use workspace::Workspace;

#[derive(Default, Clone)]
struct Host(Arc<Mutex<HostState>>);

#[derive(Default)]
struct HostState {
    workspace: Option<Workspace>,
    active: Option<String>,
    provider_setup: Option<(String, PiProcess)>,
    sessions: HashMap<String, RunningSession>,
    spare: Option<session_pool::Spare>,
}

struct RunningSession {
    root: PathBuf,
    main_root: PathBuf,
    dir: PathBuf,
    process_id: String,
    process: PiProcess,
}

impl Host {
    fn lock(&self) -> Result<MutexGuard<'_, HostState>, String> {
        self.0
            .lock()
            .map_err(|_| "Desktop session state is unavailable.".into())
    }
}

impl HostState {
    fn workspace(&self) -> Result<&Workspace, String> {
        self.workspace
            .as_ref()
            .ok_or_else(|| "Open a workspace first.".into())
    }

    fn active(&self) -> Result<&PiProcess, String> {
        self.active
            .as_ref()
            .and_then(|id| self.sessions.get(id))
            .map(|session| &session.process)
            .or_else(|| self.provider_setup.as_ref().map(|(_, process)| process))
            .ok_or_else(|| "Open a session first.".into())
    }

    fn session(&mut self, id: &str, process_id: &str) -> Result<&mut RunningSession, String> {
        self.sessions
            .get_mut(id)
            .filter(|session| session.process_id == process_id)
            .ok_or_else(|| "This connection to the Pi engine is no longer available.".into())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SessionSummary {
    id: String,
    title: String,
    updated_at: u64,
    last_message_at: Option<u64>,
    last_user_message_at: Option<u64>,
    empty: bool,
    archived: bool,
}

#[derive(Serialize)]
struct CheckoutSessions {
    root: PathBuf,
    branch: Option<String>,
    sessions: Vec<SessionSummary>,
    #[serde(rename = "worktreeAction", skip_serializing_if = "Option::is_none")]
    worktree_action: Option<workspace::WorktreeAction>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceSelection {
    workspace: Workspace,
    session_id: Option<String>,
    process_id: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SessionStart {
    id: String,
    process_id: String,
    workspace: Workspace,
}

#[tauri::command]
async fn list_stacks(app: AppHandle) -> Result<Vec<stack::Stack>, String> {
    let data = app_data(&app)?;
    run_blocking(move || stack::list(&data)).await
}

#[tauri::command]
async fn save_stack(
    app: AppHandle,
    name: String,
    members: Vec<stack::Member>,
) -> Result<stack::Stack, String> {
    let data = app_data(&app)?;
    run_blocking(move || stack::save(&data, &name, &members)).await
}

#[tauri::command]
async fn scan_api_map(
    app: AppHandle,
    host: State<'_, Host>,
) -> Result<Vec<api_map::RepoScan>, String> {
    let workspace = host.lock()?.workspace()?.clone();
    let trust = app_data(&app)?.join("ssh");
    run_blocking(move || api_map::scan(&workspace, &trust)).await
}

fn select_checkout(root: &Path, previous: &Workspace) -> Result<Workspace, String> {
    if previous.stack_name.is_some() {
        stack::checkout(root, &previous.main_root)
    } else {
        workspace::open_checkout(root, &previous.main_root)
    }
}

#[tauri::command]
async fn open_workspace(
    app: AppHandle,
    host: State<'_, Host>,
    restore: bool,
    checkout: Option<PathBuf>,
    folder: Option<PathBuf>,
    stack_id: Option<String>,
    known_sessions: HashMap<PathBuf, (String, String)>,
) -> Result<Option<WorkspaceSelection>, String> {
    let host = host.inner().clone();
    let pool = app.clone();
    let selection = run_blocking(move || {
        let switching = checkout.is_some();
        if !restore
            && !switching
            && stack_id.is_none()
            && folder.as_ref().is_none_or(|path| !path.is_absolute())
        {
            return Err("Enter an absolute local folder path.".into());
        }
        let path = checkout.or(folder);
        let mut state = host.lock()?;
        let data = app_data(&app)?;
        let (workspace, mut session_id) = if let Some(id) = stack_id {
            (stack::open(&data, &id)?, None)
        } else if let Some(path) = path {
            let workspace = if switching {
                select_checkout(&path, state.workspace()?)?
            } else {
                workspace::open(&path)?
            };
            (workspace, None)
        } else {
            if let Some(workspace) = &state.workspace {
                return Ok(Some(WorkspaceSelection {
                    workspace: workspace.clone(),
                    session_id: state.active.clone(),
                    process_id: None,
                }));
            }
            let Some(restored) = session_pool::restore_workspace(&data, state.spare.as_ref())?
            else {
                return Ok(None);
            };
            restored
        };
        let mut process_id = None;
        if let Some((id, known_process)) = known_sessions.get(&workspace.root)
            && valid_id(id)
        {
            let storage = workspace_sessions(&data, &workspace.root)?;
            let dir = storage.join(id);
            if session_exists(&dir) && matches!(session_is_archived(&dir), Ok(false)) {
                session_id = Some(id.clone());
                if state.sessions.get(id).is_some_and(|session| {
                    session.dir == dir
                        && session.process_id == *known_process
                        && session.process.is_open().unwrap_or(false)
                }) {
                    process_id = Some(known_process.clone());
                }
            }
        }
        if !restore {
            workspace::remember(&data, &workspace, session_id.as_deref())?;
        }
        state.active = session_id.clone().filter(|_| process_id.is_some());
        state.provider_setup = None;
        state.workspace = Some(workspace.clone());
        Ok(Some(WorkspaceSelection {
            workspace,
            session_id,
            process_id,
        }))
    })
    .await?;
    // A resumed session takes priority over warming an unused engine.
    if selection
        .as_ref()
        .is_some_and(|selection| selection.session_id.is_none())
    {
        session_pool::refill(&pool);
    }
    Ok(selection)
}

#[tauri::command]
async fn create_worktree(
    app: AppHandle,
    host: State<'_, Host>,
    name: String,
    branch: String,
    prefix: String,
) -> Result<PathBuf, String> {
    let host = host.inner().clone();
    let data = app_data(&app)?;
    run_blocking(move || {
        let workspace = host.lock()?.workspace()?.clone();
        if workspace.stack_name.is_some() {
            return stack::create_worktrees(&data, &workspace, &name, &branch, &prefix);
        }
        let directory = worktrees_directory(&data, &workspace)?;
        workspace::create_worktree(&workspace, &directory, &name, &branch, &prefix)
    })
    .await
}

#[tauri::command]
async fn rename_worktree(
    host: State<'_, Host>,
    root: PathBuf,
    branch: String,
    name: String,
) -> Result<String, String> {
    let host = host.inner().clone();
    run_blocking(move || {
        let mut state = host.lock()?;
        let workspace = state.workspace()?;
        if workspace.stack_name.is_some() {
            return Err("Stack worktree groups cannot be renamed here.".into());
        }
        let name = workspace::rename_worktree(workspace, &root, &branch, &name)?;
        if let Some(workspace) = state
            .workspace
            .as_mut()
            .filter(|workspace| workspace.root == root)
        {
            workspace.branch = Some(name.clone());
        }
        Ok(name)
    })
    .await
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
enum WorktreeRemovalOutcome {
    Removed { warning: Option<String> },
    NeedsForce { message: String },
}

#[tauri::command]
async fn remove_worktree(
    app: AppHandle,
    host: State<'_, Host>,
    root: PathBuf,
    cleanup: bool,
    clear_conversations: bool,
    force: bool,
) -> Result<WorktreeRemovalOutcome, String> {
    let host = host.inner().clone();
    let data = app_data(&app)?;
    run_blocking(move || {
        let mut state = host.lock()?;
        // The pre-started engine runs inside the checkout and would block its removal.
        if state.spare.as_ref().is_some_and(|spare| spare.root() == root) {
            session_pool::discard(state.spare.take());
        }
        let workspace = state.workspace()?;
        if workspace.stack_name.is_some() {
            return Err("Stack worktree groups cannot be deleted here.".into());
        }
        for session in state.sessions.values().filter(|session| session.root == root) {
            if session.process.is_open()? {
                return Err("This worktree still has an open Pi session. Restart ARMETIQ without reopening that session, then try again.".into());
            }
        }
        let directory = worktrees_directory(&data, workspace)?;
        let action = if cleanup { workspace::WorktreeAction::Cleanup } else { workspace::WorktreeAction::Delete };
        let conversations = workspace_sessions(&data, &root)?;
        if let workspace::WorktreeRemoval::NeedsForce(message) =
            workspace::remove_worktree(workspace, &directory, &root, action, force)?
        {
            return Ok(WorktreeRemovalOutcome::NeedsForce { message });
        }
        state.sessions.retain(|_, session| session.root != root);
        let (result, action) = if clear_conversations {
            (fs::remove_dir_all(&conversations), "deletion")
        } else {
            (archive_conversations(&conversations), "archiving")
        };
        let warning = match result {
            Ok(()) => None,
            Err(error) if clear_conversations && error.kind() == io::ErrorKind::NotFound => None,
            Err(error) => Some(format!(
                "Worktree removed, but conversation {action} did not finish at {}: {error}",
                conversations.display()
            )),
        };
        Ok(WorktreeRemovalOutcome::Removed { warning })
    })
    .await
}

#[tauri::command]
async fn list_sessions(
    app: AppHandle,
    host: State<'_, Host>,
    workspace_root: PathBuf,
) -> Result<Vec<CheckoutSessions>, String> {
    let workspace = host.lock()?.workspace()?.clone();
    if workspace.root != workspace_root {
        return Err("The workspace has changed.".into());
    }
    let host = host.inner().clone();
    let data = app_data(&app)?;
    run_blocking(move || {
        let checkouts = if workspace.stack_name.is_some() {
            stack::checkouts(&workspace)?
                .into_iter()
                .map(|(root, branch)| workspace::Checkout {
                    root,
                    branch,
                    worktree_action: None,
                    locked: false,
                })
                .collect()
        } else {
            workspace::list_checkouts(&workspace, &worktrees_directory(&data, &workspace)?)?
        };
        checkouts
            .into_iter()
            .map(
                |workspace::Checkout {
                     root,
                     branch,
                     worktree_action,
                     ..
                 }| {
                    let sessions = if worktree_action == Some(workspace::WorktreeAction::Cleanup) {
                        Vec::new()
                    } else {
                        let dir = workspace_sessions(&data, &root)?;
                        // Holding the lock keeps a session that is starting from being pruned.
                        let state = host.lock()?;
                        let spare = state.spare.as_ref();
                        prune_unused_sessions(&dir, |path| {
                            state.sessions.values().any(|session| session.dir == path)
                                || spare.is_some_and(|spare| spare.dir() == path)
                        });
                        let mut sessions = load_sessions(&dir)?;
                        // The pre-started session stays hidden until it is opened.
                        let hidden = spare.and_then(session_pool::Spare::hidden_id);
                        sessions.retain(|session| hidden != Some(session.id.as_str()));
                        sessions
                    };
                    Ok(CheckoutSessions {
                        root,
                        branch,
                        sessions,
                        worktree_action,
                    })
                },
            )
            .collect()
    })
    .await
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
enum SessionAction {
    Archive,
    Restore,
    Delete,
    DiscardEmpty,
}

#[tauri::command]
async fn change_session_history(
    app: AppHandle,
    host: State<'_, Host>,
    checkout: PathBuf,
    session_id: String,
    action: SessionAction,
) -> Result<bool, String> {
    if !valid_id(&session_id) {
        return Err("Invalid session ID.".into());
    }
    let host = host.inner().clone();
    run_blocking(move || {
        let mut state = host.lock()?;
        let workspace = state.workspace()?;
        if checkout != workspace.root {
            select_checkout(&checkout, workspace)?;
        }
        let data = app_data(&app)?;
        let dir = workspace_sessions(&data, &checkout)?.join(&session_id);
        if !session_exists(&dir) {
            return Err("This session no longer exists in this checkout.".into());
        }
        if matches!(action, SessionAction::DiscardEmpty) {
            let Some(session) = state.sessions.get(&session_id) else {
                return Ok(false);
            };
            if state.active.as_ref() == Some(&session_id)
                || session.dir != dir
                || !session.process.can_close()?
                || !discard_empty_session_dir(&dir)
                    .map_err(|err| format!("Could not discard the empty session: {err}"))?
            {
                return Ok(false);
            }
            state.sessions.remove(&session_id);
            return Ok(true);
        }
        let marker = archive_marker(&dir);
        if matches!(action, SessionAction::Restore) {
            return fs::remove_file(marker)
                .map(|()| true)
                .map_err(|err| format!("Could not restore the session: {err}"));
        }
        if let Some(session) = state.sessions.get(&session_id) {
            if session.dir != dir {
                return Err("This session ID is already in use in another checkout.".into());
            }
            if !session.process.can_close()? {
                return Err("Wait for the session to finish working and try again.".into());
            }
        }
        let active = state.active.as_ref() == Some(&session_id);
        if active {
            workspace::remember(&data, workspace, None)?;
        }
        if matches!(action, SessionAction::Archive) {
            archive_session(&dir).map_err(|err| format!("Could not archive the session: {err}"))?;
        }
        session_pool::discard_matching(&mut state, &dir);
        let process_id = state
            .sessions
            .remove(&session_id)
            .map(|session| session.process_id);
        if active {
            state.active = None;
        }
        if matches!(action, SessionAction::Delete)
            && let Err(err) = fs::remove_dir_all(dir)
        {
            if let Some(process_id) = process_id {
                let _ = app.emit_to(
                    "main",
                    "pi-event",
                    serde_json::json!({"processId": process_id, "event": {"type": "host_exit"}}),
                );
            }
            return Err(format!("Could not delete the session: {err}"));
        }
        Ok(true)
    })
    .await
}

#[tauri::command]
async fn start_provider_setup(app: AppHandle, host: State<'_, Host>) -> Result<String, String> {
    let host = host.inner().clone();
    run_blocking(move || {
        let mut state = host.lock()?;
        if state.active.is_some() {
            return Err("Use the current session to connect a provider.".into());
        }
        let pi = installer::ensure_installed(&app_data(&app)?)?;
        state.provider_setup = None;
        let id = Uuid::new_v4().to_string();
        let process = PiProcess::start(&pi, None, app, id.clone(), false)?;
        state.provider_setup = Some((id.clone(), process));
        Ok(id)
    })
    .await
}

#[tauri::command]
async fn start_session(
    app: AppHandle,
    host: State<'_, Host>,
    session_id: Option<String>,
    checkout: Option<PathBuf>,
    known_process_id: Option<String>,
) -> Result<SessionStart, String> {
    let host = host.inner().clone();
    let pool = app.clone();
    let started = run_blocking(move || {
        let mut state = host.lock()?;
        let current = state.workspace()?;
        let workspace = match checkout {
            Some(root) if root != current.root => select_checkout(&root, current)?,
            _ => current.clone(),
        };
        let data = app_data(&app)?;
        let storage = workspace_sessions(&data, &workspace.root)?;
        let (id, resume) = match session_id {
            Some(id) if valid_id(&id) => (id, true),
            Some(_) => return Err("Invalid session ID.".into()),
            // Reuse a running session in this checkout that was opened but never used.
            None => match state.sessions.iter().find(|(id, session)| {
                session.root == workspace.root
                    && state.active.as_ref() != Some(*id)
                    && session.process.is_open().unwrap_or(false)
                    && is_unused_session_dir(&session.dir)
            }) {
                Some((id, _)) => (id.clone(), true),
                None => match session_pool::claim(&mut state, &workspace, None) {
                    Some(id) => (id, true),
                    None => (Uuid::new_v4().to_string(), false),
                },
            },
        };
        let session_dir = storage.join(&id);
        if resume && !session_exists(&session_dir) {
            return Err(
                "This session does not belong to the current checkout or has been removed.".into(),
            );
        }
        if resume && session_is_archived(&session_dir)? {
            return Err("Restore this session before opening it.".into());
        }
        session_pool::claim(&mut state, &workspace, Some(&id));
        if let Some(session) = state.sessions.get(&id) {
            if session.dir != session_dir {
                return Err("This session ID is already in use in another checkout.".into());
            }
            if session.process.is_open()? {
                let process_id = session.process_id.clone();
                if known_process_id.as_ref() != Some(&process_id) {
                    session.process.replay_session()?;
                }
                workspace::remember(&data, &workspace, Some(&id))?;
                state.workspace = Some(workspace.clone());
                state.active = Some(id.clone());
                state.provider_setup = None;
                return Ok(SessionStart {
                    id,
                    process_id,
                    workspace,
                });
            }
            state.sessions.remove(&id);
        }
        let pi = installer::ensure_installed(&data)?;
        if !resume {
            fs::create_dir_all(&storage)
                .map_err(|err| format!("Could not create desktop session storage: {err}"))?;
            fs::create_dir(&session_dir)
                .map_err(|err| format!("Could not create desktop session: {err}"))?;
        }
        let process_id = Uuid::new_v4().to_string();
        let start = || -> Result<PiProcess, String> {
            let process = session_pool::launch(
                &app,
                &pi,
                &workspace,
                &session_dir,
                resume,
                &process_id,
                false,
            )?;
            workspace::remember(&data, &workspace, Some(&id))?;
            Ok(process)
        };
        let process = start().inspect_err(|_| {
            if !resume {
                let _ = fs::remove_dir(&session_dir);
            }
        })?;
        state.sessions.insert(
            id.clone(),
            RunningSession {
                root: workspace.root.clone(),
                main_root: workspace.main_root.clone(),
                dir: session_dir,
                process_id: process_id.clone(),
                process,
            },
        );
        state.workspace = Some(workspace.clone());
        state.active = Some(id.clone());
        state.provider_setup = None;
        Ok(SessionStart {
            id,
            process_id,
            workspace,
        })
    })
    .await?;
    // Start the engine for the next new session while this one is in use.
    session_pool::refill(&pool);
    Ok(started)
}

#[tauri::command]
fn send_prompt(
    host: State<'_, Host>,
    session_id: String,
    process_id: String,
    message: String,
    steer_id: Option<String>,
    images: Option<Vec<prompt_image::PromptImage>>,
    validation: Option<iterative_prompt::Attempt>,
) -> Result<(), String> {
    if message.trim().is_empty() || message.len() > runtime::MAX_PROMPT_BYTES {
        return Err("Enter a nonempty prompt no larger than 256 KiB.".into());
    }
    let images = images.unwrap_or_default();
    prompt_image::validate_all(&images)?;
    if validation.is_some() && (steer_id.is_some() || !images.is_empty()) {
        return Err("Loop validation requires a standalone text prompt.".into());
    }
    let mut state = host.lock()?;
    let RunningSession { dir, process, .. } = state.session(&session_id, &process_id)?;
    let expanded = prompt_targets::expand_session_mentions(&message, dir)?;
    process.prompt(
        expanded.as_deref().unwrap_or(&message),
        steer_id.as_deref(),
        &images,
        validation,
    )?;
    if steer_id.is_some() {
        return Ok(());
    }
    if let Ok(mut title) = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(dir.join("title.txt"))
    {
        let title_text: String = message
            .trim()
            .lines()
            .next()
            .unwrap_or_default()
            .chars()
            .take(72)
            .collect();
        let _ = title.write_all(title_text.as_bytes());
    }
    Ok(())
}

#[tauri::command]
fn compact_session(
    host: State<'_, Host>,
    session_id: String,
    process_id: String,
) -> Result<(), String> {
    host.lock()?
        .session(&session_id, &process_id)?
        .process
        .compact()
}

#[tauri::command]
async fn model_settings(
    app: AppHandle,
    host: State<'_, Host>,
    change: Option<model_settings::Change>,
) -> Result<model_settings::Settings, String> {
    let host = host.inner().clone();
    run_blocking(move || {
        let session = host.lock()?.active()?.begin_settings()?;
        let settings = model_settings::load(session, change, &app_data(&app)?)?;
        // A provider that runs on an ACP agent installs it once it's chosen.
        if let Some(provider) = settings.active_provider() {
            updates::want_provider(&app, provider);
        }
        Ok(settings)
    })
    .await
}

#[tauri::command]
async fn connect_provider(host: State<'_, Host>, provider: Option<String>) -> Result<(), String> {
    let host = host.inner().clone();
    run_blocking(move || {
        let session = host.lock()?.active()?.begin_settings()?;
        session.connect_provider(provider.as_deref())
    })
    .await
}

#[tauri::command]
async fn provider_catalog(
    host: State<'_, Host>,
) -> Result<Vec<model_settings::ProviderEntry>, String> {
    let host = host.inner().clone();
    run_blocking(move || {
        let session = host.lock()?.active()?.begin_settings()?;
        model_settings::providers(&session)
    })
    .await
}

#[tauri::command]
fn cancel_provider_auth(host: State<'_, Host>) -> Result<(), String> {
    host.lock()?.active()?.cancel_provider_auth()
}

#[tauri::command]
fn back_provider_auth(host: State<'_, Host>, stage: String) -> Result<(), String> {
    host.lock()?.active()?.back_provider_auth(&stage)
}

#[tauri::command]
fn open_provider_auth_url(host: State<'_, Host>, url: String) -> Result<(), String> {
    host.lock()?.active()?.open_provider_auth_url(&url)
}

#[tauri::command]
fn stop_run(host: State<'_, Host>, session_id: String, process_id: String) -> Result<(), String> {
    host.lock()?
        .session(&session_id, &process_id)?
        .process
        .stop()
}

#[tauri::command]
fn answer_pi_dialog(
    host: State<'_, Host>,
    session_id: String,
    process_id: String,
    request_id: String,
    value: Option<String>,
    confirmed: Option<bool>,
    cancelled: Option<bool>,
) -> Result<(), String> {
    let mut state = host.lock()?;
    if let Some((id, process)) = &mut state.provider_setup
        && id == &session_id
        && id == &process_id
    {
        return process.answer(&request_id, value, confirmed, cancelled);
    }
    state.session(&session_id, &process_id)?.process.answer(
        &request_id,
        value,
        confirmed,
        cancelled,
    )
}

async fn run_blocking<T: Send + 'static>(
    run: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(run)
        .await
        .map_err(|err| format!("Desktop operation failed: {err}"))?
}

fn setup_desktop(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let handle = app.handle().clone();
    let data = app_data(&handle)?;
    remote_server::init(data.clone());
    let webview_data = data.join("webview").join("main");
    std::thread::spawn(move || installer::remove_old_engines(&data));
    app.manage(api_map_watch::ApiMapWatch::default());
    app.manage(updates::Updates::new(
        handle.package_info().version.to_string(),
    ));
    session_pool::warm_restore(&handle);
    let window = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == "main")
        .ok_or("Missing main window configuration")?;
    tauri::WebviewWindowBuilder::from_config(app, window)?
        .data_directory(webview_data)
        .incognito(true)
        .build()?;
    updates::start(handle);
    Ok(())
}

fn main() {
    if let Some(code) = remote_folders::answer_askpass() {
        std::process::exit(code);
    }
    if std::env::args_os()
        .skip(1)
        .eq([std::ffi::OsStr::new("--stack-tool")])
    {
        stack::run_helper();
        return;
    }
    #[cfg(windows)]
    if std::env::args_os()
        .skip(1)
        .eq([std::ffi::OsStr::new("--armetiq-credential-vault")])
    {
        credential_vault::run_helper();
        return;
    }

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Host::default())
        .manage(terminal::Terminals::default())
        .manage(desktop_preferences::DesktopPreferences::default())
        .on_page_load(|webview, payload| {
            if webview.label() == "main"
                && matches!(payload.event(), tauri::webview::PageLoadEvent::Started)
            {
                webview.state::<terminal::Terminals>().reset();
            }
        })
        .setup(setup_desktop)
        .invoke_handler(tauri::generate_handler![
            desktop_preferences::load_desktop_preferences,
            desktop_preferences::write_desktop_preference,
            resource_discovery::discover_resources,
            external_mcp::set_external_mcp_approval,
            tool_settings::skill_settings,
            tool_settings::edit_skill_settings,
            tool_settings::mcp_settings,
            tool_settings::save_mcp_settings,
            web_search_keys::web_search_settings,
            web_search_keys::save_web_search_key,
            browser::browser_status,
            browser::browser_layout,
            browser::browser_navigate,
            browser::browser_history,
            browser::browser_page,
            browser::browser_capture,
            browser::browser_inspect,
            terminal::package_scripts::package_scripts,
            terminal::terminal_profiles,
            terminal::terminal_open,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_close,
            browser::browser_search_results,
            updates::update_status,
            updates::check_for_updates,
            remote_folders::wsl_distributions,
            remote_folders::browse_remote_folders,
            remote_server::prepare_remote_server,
            remote_server::ssh_workspace::open_ssh_folder,
            folder_picker::browse_ssh_key,
            folder_picker::browse_workspace_folder,
            folder_picker::browse_workspace_folders,
            list_stacks,
            save_stack,
            scan_api_map,
            code_graph::scan_code_graph,
            api_map_watch::watch_api_map,
            api_map_watch::unwatch_api_map,
            open_workspace,
            create_worktree,
            rename_worktree,
            remove_worktree,
            list_sessions,
            mention_sessions::list_mention_sessions,
            session_history::read_session_preview,
            session_history::session_transcript_path,
            session_telemetry::append_session_telemetry,
            session_telemetry::load_session_telemetry,
            session_telemetry::clear_session_telemetry,
            change_session_history,
            start_provider_setup,
            start_session,
            send_prompt,
            compact_session,
            prompt_targets::find_workspace_paths,
            file_explorer::list_workspace_dir,
            file_explorer::read_workspace_file,
            file_explorer::mutate_workspace_entry,
            model_settings,
            subagent::subagent_settings,
            subagent::set_subagent_settings,
            connect_provider,
            provider_catalog,
            cancel_provider_auth,
            back_provider_auth,
            open_provider_auth_url,
            external_link::open_external_link,
            stop_run,
            answer_pi_dialog
        ])
        .build(tauri::generate_context!())
        .expect("Could not initialize ARMETIQ");
    app.run(|app, event| {
        if let tauri::RunEvent::Exit = event {
            app.state::<terminal::Terminals>().shutdown();
            if let Ok(mut state) = app.state::<Host>().lock() {
                state.sessions.clear();
                state.provider_setup = None;
                session_pool::discard(state.spare.take());
            }
        }
    });
}
