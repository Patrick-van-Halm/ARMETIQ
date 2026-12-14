//! App-managed GitHub CLI (`gh`) and GitLab CLI (`glab`): install, sign-in and command setup.
//! Each CLI keeps its own config folder in ARMETIQ's app data, apart from any user install.

use std::{
    fs,
    io::{BufRead, BufReader, Read},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{Mutex, mpsc},
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use super::{
    Provider,
    accounts::{BROWSER, Credential, GitlabAccounts, credential},
};
use crate::{remote_folders::command_output, run_blocking, session_store::app_data};

const SIGN_IN_EVENT: &str = "issue-tracker-sign-in";
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const STATUS_TIMEOUT: Duration = Duration::from_secs(15);
pub(super) const TOOLS: [Tool; 2] = [Tool::Gh, Tool::Glab];
// Tokens from the environment would bypass ARMETIQ's own sign-in.
const TOKEN_VARS: [&str; 9] = [
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "GH_ENTERPRISE_TOKEN",
    "GITHUB_ENTERPRISE_TOKEN",
    "GITLAB_TOKEN",
    "GITLAB_ACCESS_TOKEN",
    "OAUTH_TOKEN",
    "GLAB_TOKEN",
    "CI_JOB_TOKEN",
];

static SIGN_IN: Mutex<Option<Child>> = Mutex::new(None);

fn account_change() -> Result<std::sync::MutexGuard<'static, ()>, String> {
    static CHANGE: Mutex<()> = Mutex::new(());
    CHANGE
        .try_lock()
        .map_err(|_| "An account change is already in progress.".into())
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Tool {
    Gh,
    Glab,
}

impl Tool {
    pub(super) fn for_provider(provider: Provider) -> Option<Self> {
        match provider {
            Provider::Github => Some(Self::Gh),
            Provider::Gitlab => Some(Self::Glab),
            Provider::Bitbucket => None,
        }
    }

    fn parse(provider: &str) -> Result<Self, String> {
        match provider {
            "github" => Ok(Self::Gh),
            "gitlab" => Ok(Self::Glab),
            _ => Err("Unknown issue tracker.".into()),
        }
    }

    fn provider(self) -> Provider {
        match self {
            Self::Gh => Provider::Github,
            Self::Glab => Provider::Gitlab,
        }
    }

    pub(super) fn name(self) -> &'static str {
        match self {
            Self::Gh => "gh",
            Self::Glab => "glab",
        }
    }

    pub(super) fn host(self) -> &'static str {
        match self {
            Self::Gh => "github.com",
            Self::Glab => super::GITLAB_HOST,
        }
    }

    pub(super) fn service(self) -> &'static str {
        match self {
            Self::Gh => "GitHub",
            Self::Glab => "GitLab",
        }
    }

    fn config_var(self) -> &'static str {
        match self {
            Self::Gh => "GH_CONFIG_DIR",
            Self::Glab => "GLAB_CONFIG_DIR",
        }
    }

    fn device_url(self) -> &'static str {
        match self {
            // aislop-ignore-next-line ai-slop/hardcoded-url -- fixed GitHub device sign-in page
            Self::Gh => "https://github.com/login/device",
            // aislop-ignore-next-line ai-slop/hardcoded-url -- fixed GitLab device sign-in page
            Self::Glab => "https://gitlab.com/oauth/device",
        }
    }
}

fn config_dir(app_data: &Path, tool: Tool) -> PathBuf {
    app_data.join("issue-trackers").join(tool.name())
}

/// The newest installed copy of the CLI, if any.
#[cfg(windows)]
pub(super) fn installed(app_data: &Path, tool: Tool) -> Option<PathBuf> {
    newest(app_data, tool).map(|(_, exe)| exe)
}

/// The installed CLI version, which WSL and SSH machines also install.
#[cfg(windows)]
pub(super) fn installed_version(app_data: &Path, tool: Tool) -> Option<semver::Version> {
    newest(app_data, tool).map(|(version, _)| version)
}

#[cfg(windows)]
fn newest(app_data: &Path, tool: Tool) -> Option<(semver::Version, PathBuf)> {
    let prefix = format!("{}-v", tool.name());
    fs::read_dir(download::tools_dir(app_data))
        .ok()?
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name();
            let version = semver::Version::parse(name.to_str()?.strip_prefix(&prefix)?).ok()?;
            let exe = entry.path().join(download::executable(tool));
            exe.is_file().then_some((version, exe))
        })
        .max_by(|(a, _), (b, _)| a.cmp_precedence(b))
}

/// Outside Windows, ARMETIQ uses the CLI on PATH with its own sign-in.
#[cfg(not(windows))]
pub(super) fn installed(_: &Path, tool: Tool) -> Option<PathBuf> {
    Some(PathBuf::from(tool.name()))
}

/// A CLI command that uses ARMETIQ's sign-in and never runs inside a checkout.
pub(super) fn command(app_data: &Path, tool: Tool, exe: &Path) -> Command {
    let config = config_dir(app_data, tool);
    let _ = fs::create_dir_all(&config);
    let mut command = Command::new(exe);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    command
        .current_dir(&config)
        .env(tool.config_var(), &config)
        .env("GIT_CONFIG_GLOBAL", config.join("gitconfig"))
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("NO_COLOR", "1")
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1")
        .env("GH_NO_EXTENSION_UPDATE_NOTIFIER", "1")
        .env("GLAB_CHECK_UPDATE", "false");
    for name in TOKEN_VARS {
        command.env_remove(name);
    }
    command
}

pub(super) fn sync_command(data: &Path, tool: Tool, exe: &Path) -> Result<Command, String> {
    let mut command = command(data, tool, exe);
    if tool == Tool::Glab
        && let Some(token) = GitlabAccounts::active_token(data)?
    {
        command.env("GITLAB_TOKEN", token);
    }
    Ok(command)
}

/// Lets local agent sessions use the app-managed CLIs and their sign-ins.
pub(crate) fn configure_engine(command: &mut Command, app_data: &Path) {
    if let Ok(Some(token)) = GitlabAccounts::active_token(app_data) {
        command.env("GITLAB_TOKEN", token);
    }
    for tool in TOOLS {
        command.env(tool.config_var(), config_dir(app_data, tool));
    }
    configure_engine_path(command, app_data);
}

pub(crate) fn configure_engine_path(command: &mut Command, app_data: &Path) {
    let mut path = Vec::new();
    for tool in TOOLS {
        if let Some(bin) = installed(app_data, tool)
            .and_then(|exe| exe.parent().map(Path::to_path_buf))
            .filter(|bin| !bin.as_os_str().is_empty())
        {
            path.push(bin);
        }
    }
    if path.is_empty() {
        return;
    }
    path.extend(std::env::split_paths(
        &std::env::var_os("PATH").unwrap_or_default(),
    ));
    if let Ok(path) = std::env::join_paths(path) {
        command.env("PATH", path);
    }
}

/// The signed-in token, for remote sessions that reuse the Windows sign-in.
pub(super) fn token(app_data: &Path, tool: Tool, timeout: Duration) -> Option<String> {
    if tool == Tool::Glab
        && let Some(token) = GitlabAccounts::active_token(app_data).ok()?
    {
        return Some(token);
    }
    let exe = installed(app_data, tool)?;
    let mut command = command(app_data, tool, &exe);
    match tool {
        Tool::Gh => command.args(["auth", "token", "--hostname", tool.host()]),
        Tool::Glab => command.args(["auth", "status", "--show-token", "--hostname", tool.host()]),
    };
    let output = command_output(command, timeout).ok()?;
    if !output.status.success() {
        return None;
    }
    let text = [output.stdout, output.stderr].concat();
    let text = String::from_utf8_lossy(&text);
    let token = match tool {
        Tool::Gh => text.lines().next()?.trim(),
        // `glab auth status --show-token` prints `Token found in <storage>: <token>`.
        Tool::Glab => text
            .lines()
            .find(|line| line.contains("Token found in"))?
            .rsplit_once(": ")?
            .1
            .trim(),
    };
    (!token.is_empty() && token.len() <= 512 && !token.contains(char::is_whitespace))
        .then(|| token.to_owned())
}

#[derive(Serialize)]
pub(super) struct Identity {
    id: String,
    pub(super) login: String,
}

#[derive(Serialize)]
pub(crate) struct Account {
    provider: Provider,
    installed: bool,
    pub(super) account: Option<String>,
    pub(super) accounts: Vec<Identity>,
}

#[derive(Deserialize)]
struct GitlabUser {
    id: u64,
    username: String,
}

fn gitlab_user(mut command: Command) -> Option<GitlabUser> {
    command.args(["api", "--hostname", Tool::Glab.host(), "user"]);
    let output = command_output(command, STATUS_TIMEOUT).ok()?;
    output
        .status
        .success()
        .then(|| serde_json::from_slice(&output.stdout).ok())
        .flatten()
}

pub(super) fn account(data: &Path, tool: Tool) -> Result<Account, String> {
    let exe = installed(data, tool);
    let mut result = Account {
        provider: tool.provider(),
        installed: exe.is_some(),
        account: None,
        accounts: Vec::new(),
    };
    let Some(exe) = exe else { return Ok(result) };
    match tool {
        Tool::Gh => {
            #[derive(Deserialize)]
            struct Login {
                login: String,
                active: bool,
            }
            #[derive(Deserialize)]
            struct Status {
                hosts: std::collections::BTreeMap<String, Vec<Login>>,
            }
            let mut command = command(data, tool, &exe);
            command.args([
                "auth",
                "status",
                "--hostname",
                tool.host(),
                "--json",
                "hosts",
            ]);
            let output = command_output(command, STATUS_TIMEOUT)?;
            if !output.status.success() {
                return Err("Could not check GitHub accounts. Try again.".into());
            }
            let mut status: Status = serde_json::from_slice(&output.stdout)
                .map_err(|_| "Could not read the GitHub accounts.")?;
            for login in status.hosts.remove(tool.host()).unwrap_or_default() {
                if login.active {
                    result.account = Some(login.login.clone());
                }
                result.accounts.push(Identity {
                    id: login.login.clone(),
                    login: login.login,
                });
            }
        }
        Tool::Glab => {
            let state = GitlabAccounts::read(data)?;
            if let Some(user) = gitlab_user(command(data, tool, &exe)) {
                result.accounts.push(Identity {
                    id: BROWSER.into(),
                    login: user.username,
                });
            }
            result.accounts.extend(
                state
                    .tokens
                    .into_iter()
                    .map(|(id, login)| Identity { id, login }),
            );
            result.account = state.selected.or_else(|| {
                result
                    .accounts
                    .iter()
                    .find(|identity| identity.id == BROWSER)
                    .map(|identity| identity.id.clone())
            });
        }
    }
    Ok(result)
}

/// Install and sign-in state for each tracker.
#[tauri::command]
pub(crate) async fn issue_tracker_accounts(app: AppHandle) -> Result<Vec<Account>, String> {
    let data = app_data(&app)?;
    run_blocking(move || TOOLS.into_iter().map(|tool| account(&data, tool)).collect()).await
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SignInStep {
    provider: Provider,
    stage: &'static str,
    code: Option<String>,
    url: Option<&'static str>,
}

/// Installs the CLI if needed and runs its device sign-in. Emits the one-time code to show.
#[tauri::command]
pub(crate) async fn sign_in_issue_tracker(
    app: AppHandle,
    provider: String,
) -> Result<Account, String> {
    let tool = Tool::parse(&provider)?;
    let data = app_data(&app)?;
    let ui = app.clone();
    let result = run_blocking(move || sign_in(&app, &data, tool)).await;
    super::gh_account::forget();
    result.inspect(|_| crate::session_pool::reset(&ui))
}

fn sign_in(app: &AppHandle, data: &Path, tool: Tool) -> Result<Account, String> {
    let _guard = account_change()?;
    if SIGN_IN.lock().map_err(|_| "Sign-in failed.")?.is_some() {
        return Err("Another sign-in is already in progress.".into());
    }
    let step = |stage, code: Option<String>| {
        let url = code.is_some().then_some(tool.device_url());
        let _ = app.emit(
            SIGN_IN_EVENT,
            SignInStep {
                provider: tool.provider(),
                stage,
                code,
                url,
            },
        );
    };
    step("installing", None);
    let exe = ensure_installed(data, tool)?;
    step("starting", None);
    let mut command = command(data, tool, &exe);
    command
        .args(["auth", "login", "--hostname", tool.host()])
        .args(["--git-protocol", "https"])
        .arg(match tool {
            Tool::Gh => "--web",
            Tool::Glab => "--device",
        })
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = command
        .spawn()
        .map_err(|_| format!("Could not start the {} CLI.", tool.service()))?;
    let (send, lines) = mpsc::channel();
    let streams: [Option<Box<dyn Read + Send>>; 2] = [
        child.stdout.take().map(|s| Box::new(s) as _),
        child.stderr.take().map(|s| Box::new(s) as _),
    ];
    for stream in streams.into_iter().flatten() {
        let send = send.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stream).lines().map_while(Result::ok) {
                if send.send(line).is_err() {
                    break;
                }
            }
        });
    }
    drop(send);
    {
        let mut slot = SIGN_IN.lock().map_err(|_| "Sign-in failed.")?;
        if slot.is_some() {
            let _ = child.kill();
            let _ = child.wait();
            return Err("Another sign-in is already in progress.".into());
        }
        *slot = Some(child);
    }
    let started = Instant::now();
    let mut shown = false;
    let status = loop {
        for line in lines.try_iter() {
            if !shown && let Some(code) = device_code(&line) {
                shown = true;
                step("code", Some(code));
            }
        }
        let mut slot = SIGN_IN.lock().map_err(|_| "Sign-in failed.")?;
        let Some(child) = slot.as_mut() else {
            return Err("Sign-in was cancelled.".into());
        };
        if let Some(status) = child.try_wait().map_err(|_| "Sign-in failed.")? {
            *slot = None;
            break status;
        }
        if started.elapsed() > SIGN_IN_TIMEOUT {
            if let Some(mut child) = slot.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
            return Err("Sign-in timed out. Try again.".into());
        }
        drop(slot);
        std::thread::sleep(Duration::from_millis(200));
    };
    let mut result = account(data, tool)?;
    if !status.success() || result.accounts.is_empty() {
        return Err(format!(
            "{} sign-in didn't complete. Try again.",
            tool.service()
        ));
    }
    if tool == Tool::Glab
        && result
            .accounts
            .iter()
            .any(|identity| identity.id == BROWSER)
    {
        let mut state = GitlabAccounts::read(data)?;
        state.selected = None;
        state.save(data)?;
        result.account = Some(BROWSER.into());
    }
    Ok(result)
}

/// The one-time code from a CLI line such as `First copy your one-time code: ABCD-1234`.
fn device_code(line: &str) -> Option<String> {
    let start = line.to_ascii_lowercase().find("one-time code")? + "one-time code".len();
    let code: String = line[start..]
        .trim_start_matches([':', ' ', '('])
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || *c == '-')
        .collect();
    (4..=16).contains(&code.len()).then_some(code)
}

#[tauri::command]
pub(crate) fn cancel_issue_tracker_sign_in() {
    let child = SIGN_IN.lock().ok().and_then(|mut slot| slot.take());
    if let Some(mut child) = child {
        let _ = child.kill();
        let _ = child.wait();
    }
}

#[tauri::command]
pub(crate) async fn sign_out_issue_tracker(
    app: AppHandle,
    provider: String,
    account_id: String,
) -> Result<Account, String> {
    change_account(app, provider, account_id, true).await
}

#[tauri::command]
pub(crate) async fn switch_issue_tracker_account(
    app: AppHandle,
    provider: String,
    account_id: String,
) -> Result<Account, String> {
    change_account(app, provider, account_id, false).await
}

async fn change_account(
    app: AppHandle,
    provider: String,
    account_id: String,
    remove: bool,
) -> Result<Account, String> {
    let tool = Tool::parse(&provider)?;
    let data = app_data(&app)?;
    let result = run_blocking(move || {
        let _guard = account_change()?;
        let exe = installed(&data, tool).ok_or("Install the issue tracker CLI first.")?;
        let current = account(&data, tool)?;
        if !current.accounts.iter().any(|entry| entry.id == account_id) {
            return Err("That account is no longer connected.".into());
        }
        if tool == Tool::Gh || (remove && account_id == BROWSER) {
            let mut command = command(&data, tool, &exe);
            command.args([
                "auth",
                if remove { "logout" } else { "switch" },
                "--hostname",
                tool.host(),
            ]);
            if tool == Tool::Gh {
                command.args(["--user", &account_id]);
            }
            if !command_output(command, STATUS_TIMEOUT)?.status.success() {
                return Err(format!(
                    "Could not update the {} account. Try again.",
                    tool.service()
                ));
            }
        }
        if tool == Tool::Glab {
            let mut state = GitlabAccounts::read(&data)?;
            if remove {
                if account_id != BROWSER {
                    credential(&account_id, Credential::Remove)?;
                    state.tokens.remove(&account_id);
                }
                if current.account.as_deref() == Some(&account_id) {
                    state.selected = if account_id != BROWSER
                        && current.accounts.iter().any(|entry| entry.id == BROWSER)
                    {
                        None
                    } else {
                        state.tokens.keys().next().cloned()
                    };
                }
            } else {
                state.selected = Some(account_id);
            }
            state.save(&data)?;
        }
        account(&data, tool)
    })
    .await;
    super::gh_account::forget();
    result.inspect(|_| crate::session_pool::reset(&app))
}

#[tauri::command]
pub(crate) async fn add_issue_tracker_account(
    app: AppHandle,
    token: String,
) -> Result<Account, String> {
    if token.is_empty() || token.len() > 512 || !token.bytes().all(|byte| byte.is_ascii_graphic()) {
        return Err("Enter a valid GitLab access token.".into());
    }
    let data = app_data(&app)?;
    run_blocking(move || {
        let _guard = account_change()?;
        let tool = Tool::Glab;
        let exe = ensure_installed(&data, tool)?;
        let mut command = command(&data, tool, &exe);
        command.env("GITLAB_TOKEN", &token);
        let user = gitlab_user(command).ok_or("GitLab could not verify this token.")?;
        let id = user.id.to_string();
        let mut state = GitlabAccounts::read(&data)?;
        credential(&id, Credential::Save(&token))?;
        state.tokens.insert(id.clone(), user.username);
        state.selected = Some(id);
        state.save(&data)?;
        account(&data, tool)
    })
    .await
    .inspect(|_| crate::session_pool::reset(&app))
}
#[cfg(windows)]
fn ensure_installed(app_data: &Path, tool: Tool) -> Result<PathBuf, String> {
    download::ensure_installed(app_data, tool)
}

#[cfg(not(windows))]
fn ensure_installed(app_data: &Path, tool: Tool) -> Result<PathBuf, String> {
    installed(app_data, tool).ok_or_else(|| format!("Install the {} CLI first.", tool.service()))
}

#[cfg(windows)]
pub(super) mod download {
    use std::{
        fs,
        io::{self, Read, Seek},
        path::{Path, PathBuf},
        sync::Mutex,
        time::Duration,
    };

    use reqwest::{blocking::Client, redirect::Policy};
    use semver::Version;
    use serde::Deserialize;
    use sha2::{Digest, Sha256};

    use super::Tool;
    use crate::installer::{check_executable, extract_zip, publish};

    const MAX_ARCHIVE: u64 = 128 * 1024 * 1024;
    const MAX_METADATA: u64 = 2 * 1024 * 1024;
    static INSTALL: Mutex<()> = Mutex::new(());

    pub(super) fn tools_dir(app_data: &Path) -> PathBuf {
        app_data.join("tools")
    }

    pub(super) fn executable(tool: Tool) -> PathBuf {
        Path::new("bin").join(format!("{}.exe", tool.name()))
    }

    fn label(tool: Tool) -> &'static str {
        match tool {
            Tool::Gh => "GitHub CLI",
            Tool::Glab => "GitLab CLI",
        }
    }

    /// Downloads the latest release, checked against its published SHA-256.
    pub(super) fn ensure_installed(app_data: &Path, tool: Tool) -> Result<PathBuf, String> {
        let _guard = INSTALL.lock().map_err(|_| "Could not install the CLI.")?;
        if let Some(exe) = super::installed(app_data, tool) {
            return Ok(exe);
        }
        let label = label(tool);
        install(app_data, tool, label)
            .map_err(|error| format!("Could not install the {label}. {error}"))
    }

    /// Download base URL and checksum file name for a release.
    fn release(tool: Tool, version: &Version) -> (String, String) {
        match tool {
            Tool::Gh => (
                // aislop-ignore-next-line ai-slop/hardcoded-url -- official GitHub CLI release downloads
                format!("https://github.com/cli/cli/releases/download/v{version}"),
                format!("gh_{version}_checksums.txt"),
            ),
            Tool::Glab => (
                // aislop-ignore-next-line ai-slop/hardcoded-url -- official GitLab CLI release downloads
                format!("https://gitlab.com/gitlab-org/cli/-/releases/v{version}/downloads"),
                "checksums.txt".into(),
            ),
        }
    }

    /// The published SHA-256 of one release file.
    fn checksum(client: &Client, base: &str, sums: &str, archive: &str) -> Result<String, String> {
        let sums = fetch(client, &format!("{base}/{sums}"), 256 * 1024, 30)?;
        String::from_utf8_lossy(&sums)
            .lines()
            .find_map(|line| {
                let (hash, name) = line.split_once("  ")?;
                (name.trim() == archive).then(|| hash.to_ascii_lowercase())
            })
            .filter(|hash| hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()))
            .ok_or_else(|| "Its checksums don't list this download.".into())
    }

    /// A Linux release archive for a WSL or SSH machine.
    pub(in crate::issue_tracker) struct LinuxArchive {
        pub url: String,
        pub sha256: String,
        /// The executable's path inside the archive.
        pub inner: String,
    }

    pub(in crate::issue_tracker) fn linux_archive(
        tool: Tool,
        version: &Version,
        machine: &str,
    ) -> Result<LinuxArchive, String> {
        let arch = match machine {
            "x86_64" | "amd64" => "amd64",
            "aarch64" | "arm64" => "arm64",
            _ => return Err("The remote machine's processor isn't supported.".into()),
        };
        let (base, sums) = release(tool, version);
        let folder = format!("{}_{version}_linux_{arch}", tool.name());
        let archive = format!("{folder}.tar.gz");
        Ok(LinuxArchive {
            sha256: checksum(&client()?, &base, &sums, &archive)?,
            url: format!("{base}/{archive}"),
            inner: match tool {
                Tool::Gh => format!("{folder}/bin/gh"),
                Tool::Glab => "bin/glab".into(),
            },
        })
    }

    fn install(app_data: &Path, tool: Tool, label: &str) -> Result<PathBuf, String> {
        let client = client()?;
        let version = latest_version(&client, tool)?;
        let (base, sums) = release(tool, &version);
        let archive = format!("{}_{version}_windows_amd64.zip", tool.name());
        let expected = checksum(&client, &base, &sums, &archive)?;
        let bytes = fetch(&client, &format!("{base}/{archive}"), MAX_ARCHIVE, 600)?;
        if !format!("{:x}", Sha256::digest(&bytes)).eq_ignore_ascii_case(&expected) {
            return Err("The download doesn't match its published checksum.".into());
        }
        let stage_error = |error: io::Error| format!("Could not stage the download: {error}");
        let dir = tools_dir(app_data);
        fs::create_dir_all(&dir).map_err(stage_error)?;
        let dir = fs::canonicalize(&dir).map_err(stage_error)?;
        let stage = tempfile::tempdir_in(&dir).map_err(stage_error)?;
        let mut file = tempfile::tempfile_in(stage.path()).map_err(stage_error)?;
        io::copy(&mut bytes.as_slice(), &mut file)
            .and_then(|_| file.rewind())
            .map_err(stage_error)?;
        let staged = stage.path().join("cli");
        fs::create_dir(&staged).map_err(stage_error)?;
        extract_zip(file, &staged, "", label)?;
        check_executable(&staged.join(executable(tool)))?;
        let target = dir.join(format!("{}-v{version}", tool.name()));
        publish(&staged, &target).map_err(|error| format!("Could not finish: {error}"))?;
        Ok(target.join(executable(tool)))
    }

    fn latest_version(client: &Client, tool: Tool) -> Result<Version, String> {
        #[derive(Deserialize)]
        struct Release {
            tag_name: String,
        }
        let invalid = |_| "The release list is unreadable.";
        let release = match tool {
            Tool::Gh => serde_json::from_slice::<Release>(&fetch(
                client,
                // aislop-ignore-next-line ai-slop/hardcoded-url -- official GitHub CLI release metadata
                "https://api.github.com/repos/cli/cli/releases/latest",
                MAX_METADATA,
                30,
            )?)
            .map_err(invalid)?,
            Tool::Glab => serde_json::from_slice::<Vec<Release>>(&fetch(
                client,
                // aislop-ignore-next-line ai-slop/hardcoded-url -- official GitLab CLI release metadata
                "https://gitlab.com/api/v4/projects/gitlab-org%2Fcli/releases?per_page=1",
                MAX_METADATA,
                30,
            )?)
            .map_err(invalid)?
            .into_iter()
            .next()
            .ok_or("No release was found.")?,
        };
        Version::parse(release.tag_name.trim_start_matches('v'))
            .ok()
            .filter(|version| version.pre.is_empty())
            .ok_or_else(|| "The latest release has an unexpected version.".into())
    }

    fn client() -> Result<Client, String> {
        Client::builder()
            .user_agent("ARMETIQ")
            .use_rustls_tls()
            .https_only(true)
            .referer(false)
            .connect_timeout(Duration::from_secs(10))
            .redirect(Policy::custom(|attempt| {
                let url = attempt.url();
                if attempt.previous().len() <= 4
                    && url.port().is_none()
                    && url.username().is_empty()
                    && url.password().is_none()
                    && matches!(
                        url.host_str(),
                        Some(
                            "gitlab.com"
                                | "release-assets.githubusercontent.com"
                                | "objects.githubusercontent.com"
                        )
                    )
                {
                    attempt.follow()
                } else {
                    attempt.error("Unexpected download redirect")
                }
            }))
            .build()
            .map_err(|_| "Could not prepare the download.".into())
    }

    fn fetch(client: &Client, url: &str, limit: u64, timeout: u64) -> Result<Vec<u8>, String> {
        let response = client
            .get(url)
            .header(reqwest::header::ACCEPT_ENCODING, "identity")
            .timeout(Duration::from_secs(timeout))
            .send()
            .map_err(|_| "Check your connection and try again.")?;
        if response.status() != reqwest::StatusCode::OK {
            return Err(format!("The server answered HTTP {}.", response.status()));
        }
        let mut body = Vec::new();
        response
            .take(limit + 1)
            .read_to_end(&mut body)
            .map_err(|_| "The download was interrupted.")?;
        if body.len() as u64 > limit {
            return Err("The download is larger than expected.".into());
        }
        Ok(body)
    }
}

#[cfg(test)]
mod tests {
    use super::device_code;

    #[test]
    fn reads_device_codes_from_both_clis() {
        assert_eq!(
            device_code("! One-time code (B6BB-1642) copied to clipboard").as_deref(),
            Some("B6BB-1642")
        );
        assert_eq!(
            device_code("First copy your one-time code: 9WVCVG19").as_deref(),
            Some("9WVCVG19")
        );
        assert_eq!(device_code("Waiting for authorization..."), None);
    }
}
