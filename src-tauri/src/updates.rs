// Keeps the Pi engine up to date in the background, and installs and updates the Node.js
// runtime and each ACP agent only once its provider is used.
use crate::agent_runtime::{self, Agent};
use crate::{app_data, engine_restart::restart_sessions, installer, run_blocking};
use semver::Version;
use serde::Serialize;
use std::collections::HashSet;
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

const CHECK_INTERVAL: Duration = Duration::from_secs(6 * 60 * 60);

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Phase {
    Waiting,
    Checking,
    Updating,
    Current,
    NotInstalled,
    // Installed or updated the next time its provider is used.
    OnDemand,
    Failed,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Component {
    id: &'static str,
    label: &'static str,
    // Set for components that belong to an ACP agent, which the app shows while installing.
    agent: Option<String>,
    version: Option<String>,
    phase: Phase,
    // The version being installed while updating.
    target: Option<String>,
    message: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    app_version: String,
    components: Vec<Component>,
    checking: bool,
    checked_at: Option<u64>,
}

pub struct Updates {
    status: Mutex<UpdateStatus>,
    running: Mutex<()>,
    wanted: Mutex<HashSet<&'static str>>,
    failures: Mutex<Vec<(&'static str, String)>>,
}

impl Updates {
    pub fn new(app_version: String) -> Self {
        let component = |id, label, agent| Component {
            id,
            label,
            agent,
            version: None,
            phase: Phase::Waiting,
            target: None,
            message: None,
        };
        let mut components = vec![
            component("pi", "Pi engine", None),
            component("node", "Node.js runtime", Some("Node.js".into())),
        ];
        components.extend(
            agent_runtime::AGENTS.iter().map(|agent| {
                component(agent.id, agent.label, Some(format!("the {}", agent.label)))
            }),
        );
        Self {
            status: Mutex::new(UpdateStatus {
                app_version,
                components,
                checking: false,
                checked_at: None,
            }),
            running: Mutex::new(()),
            wanted: Mutex::new(HashSet::new()),
            failures: Mutex::new(Vec::new()),
        }
    }

    fn snapshot(&self) -> Result<UpdateStatus, String> {
        self.status
            .lock()
            .map(|status| status.clone())
            .map_err(|_| "Update status is unavailable.".into())
    }

    fn wanted(&self, id: &str) -> bool {
        self.wanted.lock().is_ok_and(|wanted| wanted.contains(id))
    }
}

fn change(app: &AppHandle, edit: impl FnOnce(&mut UpdateStatus)) {
    let updates = app.state::<Updates>();
    let Ok(mut status) = updates.status.lock() else {
        return;
    };
    edit(&mut status);
    let _ = app.emit_to("main", "updates-changed", status.clone());
}

fn set(
    app: &AppHandle,
    id: &str,
    phase: Phase,
    version: Option<&Version>,
    target: Option<&Version>,
    message: Option<String>,
) {
    change(app, |status| {
        if let Some(component) = status
            .components
            .iter_mut()
            .find(|component| component.id == id)
        {
            component.phase = phase;
            // The installed version; `None` when nothing is installed.
            component.version = version.map(Version::to_string);
            component.target = target.map(Version::to_string);
            component.message = message;
        }
    });
}

// Installs `latest` when it is newer than `installed`. Returns whether anything changed.
fn update(
    app: &AppHandle,
    id: &str,
    installed: Option<Version>,
    latest: Result<Version, String>,
    install: impl FnOnce(&Version) -> Result<(), String>,
) -> Result<bool, String> {
    let result = latest.and_then(|latest| {
        if installed
            .as_ref()
            .is_some_and(|installed| !latest.cmp_precedence(installed).is_gt())
        {
            set(app, id, Phase::Current, installed.as_ref(), None, None);
            return Ok(false);
        }
        set(
            app,
            id,
            Phase::Updating,
            installed.as_ref(),
            Some(&latest),
            None,
        );
        install(&latest)?;
        set(app, id, Phase::Current, Some(&latest), None, None);
        Ok(true)
    });
    if let Err(error) = &result {
        set(
            app,
            id,
            Phase::Failed,
            installed.as_ref(),
            None,
            Some(error.clone()),
        );
    }
    result
}

fn check_pi(app: &AppHandle, data: &Path) -> bool {
    match installer::installed_version(data) {
        Ok(Some(installed)) => update(
            app,
            "pi",
            Some(installed),
            installer::check_release().and_then(|release| release.version()),
            |version| {
                let release = installer::check_release()?;
                if release.version()? != *version {
                    return Err(
                        "The available update changed. ARMETIQ will try again later.".into(),
                    );
                }
                installer::install_update(data, &release).map(|_| ())
            },
        )
        .unwrap_or(false),
        // Pi installs itself when the first session opens, so only an installed engine is updated.
        Ok(None) => {
            set(
                app,
                "pi",
                Phase::NotInstalled,
                None,
                None,
                Some("Installs when you open a workspace.".into()),
            );
            false
        }
        Err(error) => {
            set(app, "pi", Phase::Failed, None, None, Some(error));
            false
        }
    }
}

// Installs or updates Node.js and then `agent`.
// Returns whether anything was installed.
fn ensure_agent(app: &AppHandle, data: &Path, agent: &Agent) -> Result<bool, String> {
    let node = agent_runtime::node(data).map(|(version, _)| version);
    set(app, "node", Phase::Checking, node.as_ref(), None, None);
    let node_result = update(app, "node", node, agent_runtime::latest_node(), |version| {
        agent_runtime::install_node(data, version)
    });
    let node_changed = node_result.as_ref().is_ok_and(|changed| *changed);
    let installed = agent_runtime::agent(data, agent).map(|(version, _)| version);
    // An older runtime still works when only the update failed.
    if let Err(error) = node_result
        && agent_runtime::node(data).is_none()
    {
        let message = format!(
            "{} needs the Node.js runtime, which couldn't be installed: {error}",
            agent.product
        );
        set(
            app,
            agent.id,
            Phase::Failed,
            installed.as_ref(),
            None,
            Some(message.clone()),
        );
        return Err(message);
    }
    set(
        app,
        agent.id,
        Phase::Checking,
        installed.as_ref(),
        None,
        None,
    );
    update(
        app,
        agent.id,
        installed,
        agent_runtime::latest_agent(agent),
        |version| agent_runtime::install_agent(data, agent, version),
    )
    .map(|changed| changed || node_changed)
}

fn record(app: &AppHandle, data: &Path, agent: &'static Agent, result: &Result<bool, String>) {
    let updates = app.state::<Updates>();
    let Ok(mut failures) = updates.failures.lock() else {
        return;
    };
    failures.retain(|(id, _)| *id != agent.id);
    if let Err(error) = result {
        failures.push((agent.id, error.clone()));
    }
    let _ = agent_runtime::write_manifest(data, &failures);
}

fn on_demand(app: &AppHandle, data: &Path, agent: &Agent) {
    let installed = agent_runtime::agent(data, agent).map(|(version, _)| version);
    let message = if installed.is_some() {
        format!("Updates when you next use {}.", agent.product)
    } else {
        format!("Installs when you first use {}.", agent.product)
    };
    set(
        app,
        agent.id,
        Phase::OnDemand,
        installed.as_ref(),
        None,
        Some(message),
    );
}

// Whether any earlier session got a reply from `provider`.
fn used_before(data: &Path, provider: &str) -> bool {
    let needle = format!("\"provider\":\"{provider}\"");
    let Ok(workspaces) = fs::read_dir(data.join("sessions")) else {
        return false;
    };
    workspaces
        .filter_map(Result::ok)
        .filter_map(|workspace| fs::read_dir(workspace.path()).ok())
        .flatten()
        .filter_map(Result::ok)
        .filter_map(|session| fs::read_dir(session.path()).ok())
        .flatten()
        .filter_map(Result::ok)
        .filter(|log| log.path().extension().is_some_and(|ext| ext == "jsonl"))
        .any(|log| {
            fs::File::open(log.path()).is_ok_and(|file| {
                BufReader::new(file)
                    .lines()
                    .map_while(Result::ok)
                    .any(|line| line.contains("\"role\":\"assistant\"") && line.contains(&needle))
            })
        })
}

// `ids` are the changed components. Agent-only changes refresh affected remote sessions.
fn switch_sessions(app: &AppHandle, data: &Path, ids: &[&str]) {
    if ids.is_empty() {
        return;
    }
    let Ok(Some(executable)) = installer::current_executable(data) else {
        return;
    };
    let providers = (!ids.contains(&"pi")).then(|| {
        ids.iter()
            .filter_map(|id| agent_runtime::by_id(id).map(|agent| agent.provider))
            .collect::<Vec<_>>()
    });
    if restart_sessions(app, &executable, providers.as_deref()).unwrap_or(1) > 0 {
        change(app, |status| {
            for component in &mut status.components {
                if ids.contains(&component.id) && component.message.is_none() {
                    component.message = Some(
                        "Some open sessions couldn't switch. Restart ARMETIQ to use this version everywhere.".into(),
                    );
                }
            }
        });
    }
}

// Checks everything once. Returns the components that changed.
fn check(app: &AppHandle, data: &Path) -> Vec<&'static str> {
    let updates = app.state::<Updates>();
    agent_runtime::prune(data);
    set(
        app,
        "pi",
        Phase::Checking,
        installer::installed_version(data).ok().flatten().as_ref(),
        None,
        None,
    );
    let mut changed = Vec::new();
    if check_pi(app, data) {
        changed.push("pi");
    }

    for agent in agent_runtime::AGENTS {
        if !updates.wanted(agent.id)
            && used_before(data, agent.provider)
            && let Ok(mut wanted) = updates.wanted.lock()
        {
            wanted.insert(agent.id);
        }
    }
    let wanted: Vec<_> = agent_runtime::AGENTS
        .iter()
        .copied()
        .filter(|agent| updates.wanted(agent.id))
        .collect();
    if wanted.is_empty() {
        set(
            app,
            "node",
            Phase::OnDemand,
            agent_runtime::node(data)
                .map(|(version, _)| version)
                .as_ref(),
            None,
            Some("Installs with the first agent you use.".into()),
        );
        let _ = agent_runtime::write_manifest(data, &[]);
    }
    for agent in agent_runtime::AGENTS {
        if wanted.iter().any(|item| item.id == agent.id) {
            let result = ensure_agent(app, data, agent);
            record(app, data, agent, &result);
            if result == Ok(true) {
                changed.push(agent.id);
            }
        } else {
            on_demand(app, data, agent);
        }
    }
    changed
}

fn run(app: &AppHandle) {
    let Ok(data) = app_data(app) else { return };
    let changed = {
        let updates = app.state::<Updates>();
        let Ok(_running) = updates.running.lock() else {
            return;
        };
        change(app, |status| status.checking = true);
        let changed = check(app, &data);
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |time| time.as_millis() as u64);
        change(app, |status| {
            status.checking = false;
            status.checked_at = Some(now);
        });
        changed
    };
    // Waiting for idle sessions must not hold up other checks or installs.
    switch_sessions(app, &data, &changed);
}

// Installs or updates an agent because its provider is about to be used. Does nothing when
// the agent is already installed and kept up to date.
pub fn want_agent(app: &AppHandle, id: &str) {
    let Some(agent) = agent_runtime::by_id(id) else {
        return;
    };
    let Ok(data) = app_data(app) else { return };
    let updates = app.state::<Updates>();
    let Ok(mut wanted) = updates.wanted.lock() else {
        return;
    };
    let failed = updates
        .failures
        .lock()
        .is_ok_and(|failures| failures.iter().any(|(item, _)| *item == agent.id));
    if wanted.contains(agent.id) && !failed && agent_runtime::agent(&data, agent).is_some() {
        return;
    }
    wanted.insert(agent.id);
    drop(wanted);
    let app = app.clone();
    std::thread::spawn(move || {
        let result = {
            let updates = app.state::<Updates>();
            // Waits for a background check that may already be installing this agent.
            let Ok(_running) = updates.running.lock() else {
                return;
            };
            // Clear an earlier failure so Pi waits for this attempt instead of reporting it.
            record(&app, &data, agent, &Ok(false));
            let result = ensure_agent(&app, &data, agent);
            record(&app, &data, agent, &result);
            result
        };
        if result == Ok(true) {
            switch_sessions(&app, &data, &[agent.id]);
        }
    });
}

pub fn want_provider(app: &AppHandle, provider: &str) {
    if let Some(agent) = agent_runtime::for_provider(provider) {
        want_agent(app, agent.id);
    }
}

pub fn start(app: AppHandle) {
    std::thread::spawn(move || {
        loop {
            run(&app);
            std::thread::sleep(CHECK_INTERVAL);
        }
    });
}

#[tauri::command]
pub async fn update_status(app: AppHandle) -> Result<UpdateStatus, String> {
    app.state::<Updates>().snapshot()
}

#[tauri::command]
pub async fn check_for_updates(app: AppHandle) -> Result<(), String> {
    run_blocking(move || {
        run(&app);
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::used_before;
    use std::fs;

    #[test]
    fn only_a_reply_from_the_provider_counts_as_earlier_use() {
        let data = tempfile::tempdir().unwrap();
        let session = data.path().join("sessions/workspace/session");
        fs::create_dir_all(&session).unwrap();
        let log = session.join("log.jsonl");
        // Choosing a model or replying with another provider doesn't need the agent.
        fs::write(
            &log,
            concat!(
                r#"{"type":"model_change","provider":"claude-code","modelId":"claude-opus-5-5"}"#,
                "\n",
                r#"{"type":"message","message":{"role":"assistant","provider":"openai-codex"}}"#,
                "\n",
            ),
        )
        .unwrap();
        assert!(!used_before(data.path(), "claude-code"));
        assert!(!used_before(
            tempfile::tempdir().unwrap().path(),
            "claude-code"
        ));

        fs::write(
            &log,
            r#"{"type":"message","message":{"role":"assistant","provider":"claude-code"}}"#,
        )
        .unwrap();
        assert!(used_before(data.path(), "claude-code"));
    }
}
