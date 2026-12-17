#![recursion_limit = "512"]
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(windows)]
mod agent_runtime;
mod api_map;
mod api_map_watch;
mod armetiq_sessions;
mod armetiq_settings;
mod branch_switch;
mod branch_watch;
mod browser;
mod builtin_skills;
#[cfg(windows)]
mod claude_login;
mod code_graph;
mod context_limits;
mod conversation_history;
mod credential_vault;
mod desktop_preferences;
mod engine_restart;
mod external_link;
mod external_mcp;
mod file_explorer;
mod folder_picker;
mod installer;
mod issue_tracker;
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
mod run_notifications;
mod runtime;
mod session_history;
mod session_pool;
mod session_recovery;
mod session_start;
mod session_store;
mod session_telemetry;
mod stack;
mod stack_catalog;
mod stack_git;
mod stack_search;
mod stack_target;
mod subagent;
mod terminal;
mod tool_settings;
mod updates;
mod web_search_keys;
mod window_lifecycle;
mod workspace;
mod worktree_lifecycle;
mod worktree_preview;

use std::{
    collections::HashMap,
    fs, io,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
};

use runtime::PiProcess;
use serde::Serialize;
use session_store::{
    app_data, archive_conversations, archive_marker, archive_session, discard_empty_session_dir,
    load_sessions, prune_unused_sessions, session_exists, session_is_archived, valid_id,
    workspace_sessions, worktrees_directory,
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
    one_off: bool,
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

fn select_checkout(root: &Path, previous: &Workspace) -> Result<Workspace, String> {
    if previous.stack_name.is_some() {
        stack::checkout(root, &previous.main_root)
    } else {
        workspace::open_checkout(root, &previous.main_root)
    }
}

#[tauri::command]
#[expect(
    clippy::too_many_arguments,
    reason = "Tauri passes each open option as its own command argument."
)]
async fn open_workspace(
    app: AppHandle,
    host: State<'_, Host>,
    restore: bool,
    checkout: Option<PathBuf>,
    folder: Option<PathBuf>,
    stack_id: Option<String>,
    init_git: Option<bool>,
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
                workspace::open(&path, init_git.unwrap_or(false))?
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
    stack_selection: Option<stack::WorktreeSelection>,
) -> Result<PathBuf, String> {
    let host = host.inner().clone();
    let data = app_data(&app)?;
    run_blocking(move || {
        let projects = desktop_preferences::worktree_projects(app)?;
        let state = host.lock()?;
        let workspace = state.workspace()?.clone();
        if workspace.stack_name.is_some() {
            return stack::create_worktrees(
                &data,
                &workspace,
                &name,
                &branch,
                &prefix,
                stack_selection,
                &projects,
            );
        }
        drop(state);
        if stack_selection.is_some() {
            return Err("The stack checkout has changed. Open New worktree again.".into());
        }
        let directory = worktrees_directory(&data, &workspace)?;
        workspace::create_worktree(&workspace, &directory, &name, &branch, &prefix, &projects)
    })
    .await
}

#[tauri::command]
async fn rename_worktree(
    app: AppHandle,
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
            let data = app_data(&app)?;
            let group = stack::GroupManagement::load(workspace, &root)?;
            if group.branch() != name.trim() {
                group.require_idle(&data, &state)?;
            }
            return group.rename(&data, &branch, &name);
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
    expected_branch: Option<String>,
    clear_conversations: bool,
    force: bool,
) -> Result<WorktreeRemovalOutcome, String> {
    let host = host.inner().clone();
    let data = app_data(&app)?;
    run_blocking(move || {
        let projects = desktop_preferences::worktree_projects(app)?;
        let mut state = host.lock()?;
        let stack = state.workspace()?.stack_name.is_some();
        // The pre-started engine runs inside the checkout and would block its removal.
        if !stack && state.spare.as_ref().is_some_and(|spare| spare.root() == root) {
            session_pool::discard(state.spare.take());
        }
        let workspace = state.workspace()?;
        let conversations = workspace_sessions(&data, &root)?;
        if !clear_conversations {
            conversation_history::remember_checkout(&data, &root, &workspace.main_root, workspace.stack_name.as_deref())?;
        }
        if stack {
            if cleanup || force {
                return Err("Stack worktree groups can only be deleted without force.".into());
            }
            let group = stack::GroupManagement::load(workspace, &root)?;
            if expected_branch.as_deref() != Some(group.branch()) {
                return Err("The saved group branch has changed. Open Delete worktree again.".into());
            }
            group.require_idle(&data, &state)?;
            group.remove(&data, &projects)?;
        } else {
            for session in state.sessions.values().filter(|session| session.root == root) {
                if session.process.is_open()? {
                    return Err("This worktree still has an open Pi session. Close the blocking session and try again.".into());
                }
            }
            let directory = worktrees_directory(&data, workspace)?;
            let action = if cleanup { workspace::WorktreeAction::Cleanup } else { workspace::WorktreeAction::Delete };
            if let workspace::WorktreeRemoval::NeedsForce(message) =
                workspace::remove_worktree(workspace, &directory, &root, action, force, &projects)?
            {
                return Ok(WorktreeRemovalOutcome::NeedsForce { message });
            }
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
                    worktree_action: branch.as_ref().map(|_| workspace::WorktreeAction::Delete),
                    branch,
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
                        let removed = prune_unused_sessions(&dir, |path| {
                            state.sessions.values().any(|session| session.dir == path)
                                || spare.is_some_and(|spare| spare.dir() == path)
                        });
                        for id in removed {
                            browser::remove_session(&app, &data, &workspace.main_root, &id);
                        }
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
        let main_root = workspace.main_root.clone();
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
            browser::remove_session(&app, &data, &main_root, &session_id);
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
        if matches!(action, SessionAction::Delete) {
            browser::remove_session(&app, &data, &main_root, &session_id);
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

#[tauri::command(async)]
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
    app: AppHandle,
    host: State<'_, Host>,
) -> Result<Vec<model_settings::ProviderEntry>, String> {
    let host = host.inner().clone();
    run_blocking(move || {
        // Release the engine before asking Claude Code, which can take a few seconds.
        #[cfg_attr(
            not(windows),
            expect(unused_mut, reason = "Only Windows adds sign-in expiry.")
        )]
        let mut providers = {
            let session = host.lock()?.active()?.begin_settings()?;
            model_settings::providers(&session)?
        };
        #[cfg(windows)]
        if let Some(entry) = providers
            .iter_mut()
            .find(|entry| entry.id == agent_runtime::CLAUDE.provider)
        {
            entry.login_expires_at = claude_login::expires_at(&app_data(&app)?);
        }
        #[cfg(not(windows))]
        let _ = app;
        Ok(providers)
    })
    .await
}

/// Check the destination after the WebView's async model refresh, in case the user switched sessions.
fn usage_process<'a>(host: &'a HostState, process_id: &str) -> Result<&'a PiProcess, String> {
    let active = host
        .active
        .as_ref()
        .and_then(|id| host.sessions.get(id))
        .map(|session| session.process_id.as_str())
        .or_else(|| host.provider_setup.as_ref().map(|(id, _)| id.as_str()));
    if active != Some(process_id) {
        return Err("The session changed. Try again in the active session.".into());
    }
    host.active()
}

/// Only return readings already checked by the active engine, never an unverified disk snapshot.
#[tauri::command]
fn provider_usage(
    host: State<'_, Host>,
    process_id: String,
) -> Result<Vec<serde_json::Value>, String> {
    usage_process(&*host.lock()?, &process_id)?.usage_updates()
}

#[tauri::command]
async fn refresh_provider_usage(
    host: State<'_, Host>,
    process_id: String,
    providers: Option<Vec<String>>,
) -> Result<(), String> {
    let host = host.inner().clone();
    run_blocking(move || {
        if providers.as_ref().is_some_and(Vec::is_empty) {
            return Ok(());
        }
        let session = usage_process(&*host.lock()?, &process_id)?.begin_settings()?;
        session.refresh_usage(providers.as_deref()).map(|_| ())
    })
    .await
}

#[tauri::command]
async fn redeem_usage_reset(
    host: State<'_, Host>,
    process_id: String,
    provider: String,
    credit: String,
) -> Result<serde_json::Value, String> {
    let host = host.inner().clone();
    run_blocking(move || {
        let session = usage_process(&*host.lock()?, &process_id)?.begin_settings()?;
        session.redeem_usage_reset(&provider, &credit)
    })
    .await
}

#[tauri::command(async)]
fn cancel_provider_auth(host: State<'_, Host>) -> Result<(), String> {
    host.lock()?.active()?.cancel_provider_auth()
}

#[tauri::command(async)]
fn back_provider_auth(host: State<'_, Host>, stage: String) -> Result<(), String> {
    host.lock()?.active()?.back_provider_auth(&stage)
}

#[tauri::command(async)]
fn open_provider_auth_url(host: State<'_, Host>, url: String) -> Result<(), String> {
    host.lock()?.active()?.open_provider_auth_url(&url)
}

#[tauri::command(async)]
fn stop_run(host: State<'_, Host>, session_id: String, process_id: String) -> Result<(), String> {
    host.lock()?
        .session(&session_id, &process_id)?
        .process
        .stop()
}

#[tauri::command(async)]
fn recall_steers(
    host: State<'_, Host>,
    session_id: String,
    process_id: String,
    request_id: String,
) -> Result<(), String> {
    host.lock()?
        .session(&session_id, &process_id)?
        .process
        .recall_steers(&request_id)
}

#[tauri::command(async)]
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

mod desktop_startup;

fn main() {
    if let Some(code) = remote_folders::answer_askpass() {
        std::process::exit(code);
    }
    if code_graph::dispatch_helper() || stack::dispatch_helper() {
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
        .setup(desktop_startup::setup_desktop)
        .invoke_handler(tauri::generate_handler![
            run_notifications::notify_run,
            model_settings::provider_settings_action,
            remote_folders::host_key::inspect_ssh_host,
            remote_folders::host_key::trust_ssh_host,
            remote_folders::host_key::forget_ssh_password,
            window_lifecycle::window_lifecycle_ready,
            window_lifecycle::resolve_window_close,
            session_recovery::close_saved_session,
            session_recovery::save_composer,
            session_recovery::read_composer,
            worktree_preview::worktree_destination,
            worktree_preview::inspect_worktree,
            worktree_preview::reveal_worktree,
            conversation_history::search_conversations,
            conversation_history::read_conversation_markdown,
            conversation_history::rename_conversation,
            conversation_history::export_conversations,
            desktop_preferences::recover_desktop_preferences,
            desktop_preferences::replace_desktop_preferences,
            desktop_preferences::open_desktop_folder,
            desktop_preferences::desktop_settings_storage,
            browser::browser_restore,
            browser::browser_reopen,
            browser::browser_find,
            browser::browser_open_external,
            file_explorer::search_workspace_files,
            file_explorer::workspace_file_location,
            file_explorer::workspace_reference_stamps,
            file_explorer::read_workspace_file_base,
            file_explorer::load_workspace_file_state,
            file_explorer::write_workspace_file_state,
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
            browser::browser_emulate,
            browser::browser_emulate_agent,
            browser::browser_devtools,
            browser::browser_diagnostics,
            browser::browser_page,
            browser::browser_capture,
            browser::browser_inspect,
            browser::browser_interact,
            browser::browser_elements,
            browser::browser_profile,
            browser::browser_tabs,
            browser::browser_tab,
            browser::browser_tab_lock,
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
            remote_folders::requests::cancel_remote_browse,
            remote_folders::create_remote_folder,
            remote_server::prepare_remote_server,
            remote_server::dropped_mentions::prepare_dropped_mentions,
            remote_server::connecting::remote_connecting,
            remote_server::connecting::cancel_remote_connecting,
            remote_server::ssh_workspace::open_ssh_folder,
            folder_picker::browse_ssh_key,
            folder_picker::browse_workspace_folder,
            folder_picker::browse_workspace_folders,
            list_stacks,
            stack_catalog::list_archived_stacks,
            stack_catalog::set_stack_archived,
            save_stack,
            stack::membership::update_stack,
            stack_catalog::rename_stack,
            api_map::scan_api_map,
            issue_tracker::detect_issue_sources,
            issue_tracker::sync_issues,
            issue_tracker::cli::issue_tracker_accounts,
            issue_tracker::cli::sign_in_issue_tracker,
            issue_tracker::cli::cancel_issue_tracker_sign_in,
            issue_tracker::cli::sign_out_issue_tracker,
            issue_tracker::cli::switch_issue_tracker_account,
            issue_tracker::cli::add_issue_tracker_account,
            code_graph::scan_code_graph,
            api_map_watch::watch_api_map,
            api_map_watch::unwatch_api_map,
            branch_watch::watch_branch,
            branch_watch::workspace_branch,
            branch_switch::workspace_branches,
            branch_switch::switch_workspace_branch,
            open_workspace,
            create_worktree,
            rename_worktree,
            remove_worktree,
            list_sessions,
            session_store::list_checkout_sessions,
            mention_sessions::list_mention_sessions,
            session_history::read_session_preview,
            session_history::session_transcript_path,
            session_telemetry::append_session_telemetry,
            session_telemetry::load_session_telemetry,
            session_telemetry::clear_session_telemetry,
            change_session_history,
            start_provider_setup,
            session_start::start_session,
            session_start::start_one_off_session,
            session_start::close_one_off_session,
            prompt_targets::send_prompt,
            prompt_image::read_chat_image,
            compact_session,
            prompt_targets::find_workspace_paths,
            file_explorer::list_workspace_dir,
            file_explorer::read_workspace_file,
            file_explorer::media::read_workspace_media,
            file_explorer::mutate_workspace_entry,
            file_explorer::write_workspace_file,
            file_explorer::workspace_git_changes,
            file_explorer::workspace_stack_status,
            model_settings,
            subagent::subagent_settings,
            subagent::set_subagent_settings,
            connect_provider,
            provider_catalog,
            provider_usage,
            refresh_provider_usage,
            redeem_usage_reset,
            cancel_provider_auth,
            back_provider_auth,
            open_provider_auth_url,
            external_link::open_external_link,
            stop_run,
            recall_steers,
            answer_pi_dialog
        ])
        .build(tauri::generate_context!())
        .expect("Could not initialize ARMETIQ");
    app.run(|app, event| {
        if let tauri::RunEvent::Exit = &event {
            app.state::<terminal::Terminals>().shutdown();
            if let Ok(mut state) = app.state::<Host>().lock() {
                state.sessions.clear();
                state.provider_setup = None;
                session_pool::discard(state.spare.take());
            }
        }
        window_lifecycle::on_event(app, &event);
    });
}
