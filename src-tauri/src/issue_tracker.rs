mod accounts;
pub(crate) mod cli;
pub(crate) mod gh_account;
pub(crate) mod remote;

use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
    process::Output,
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize, de::IgnoredAny};
use tauri::{AppHandle, State, Url};

use crate::{
    Host, api_map, remote_folders::command_output, run_blocking, session_store::app_data,
    stack_git::GitTarget, stack_target::Runner, workspace::Workspace,
};

const BATCH_SIZE: usize = 100;
const GITLAB_HOST: &str = "gitlab.com";
const MAX_ISSUE_NUMBER: u64 = 9_007_199_254_740_991; // JavaScript's largest safe integer.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
const SYNC_TIMEOUT: Duration = Duration::from_secs(60);
const GIT_DISCOVERY_ERROR: &str = "Could not read the workspace's Git remotes.";

#[derive(Clone, Copy, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "lowercase")]
enum Provider {
    Github,
    Gitlab,
    Bitbucket,
}

#[derive(Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct IssueSource {
    provider: Provider,
    repository: String,
    root: String,
}

#[derive(Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum IssueState {
    #[serde(alias = "opened")]
    Open,
    Closed,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Issue {
    number: u64,
    title: String,
    description: String,
    url: String,
    state: IssueState,
    updated_at: String,
}

#[derive(Deserialize)]
struct ApiIssue {
    #[serde(alias = "iid")]
    number: u64,
    title: String,
    #[serde(alias = "body")]
    description: Option<String>,
    state: IssueState,
    updated_at: String,
    pull_request: Option<IgnoredAny>,
}

fn parse_remote(remote: &str) -> Option<(Provider, String)> {
    if remote
        .chars()
        .any(|ch| ch.is_control() || ch.is_whitespace())
    {
        return None;
    }
    let (host, path) = if remote.contains("://") {
        let url = Url::parse(remote).ok()?;
        if !matches!(url.scheme(), "http" | "https" | "ssh" | "git")
            || url.port().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return None;
        }
        (
            url.host_str()?.to_ascii_lowercase(),
            url.path().strip_prefix('/')?.to_owned(),
        )
    } else {
        let (authority, path) = remote.split_once(':')?;
        let host = authority.rsplit('@').next()?;
        (host.to_ascii_lowercase(), path.to_owned())
    };
    let provider = match host.as_str() {
        "github.com" => Provider::Github,
        "gitlab.com" => Provider::Gitlab,
        "bitbucket.org" => Provider::Bitbucket,
        _ => return None,
    };
    let path = path.trim_end_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    let mut segments = 0;
    for segment in path.split('/') {
        if segment.is_empty()
            || matches!(segment, "." | "..")
            || !segment
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
        {
            return None;
        }
        segments += 1;
    }
    if !(2..=20).contains(&segments) || (provider != Provider::Gitlab && segments != 2) {
        return None;
    }
    Some((provider, path.to_owned()))
}

fn discover(
    workspace: &Workspace,
    trust: &Path,
    root: Option<&str>,
    check_remote: bool,
) -> Result<BTreeSet<IssueSource>, String> {
    let mut sources = BTreeSet::new();
    let mut failed = false;
    for (_, target, path) in api_map::repos(workspace).map_err(|_| GIT_DISCOVERY_ERROR)? {
        if !check_remote
            && workspace.stack_name.is_some()
            && !matches!(target, crate::stack_target::Target::Local)
        {
            continue;
        }
        if root.is_some_and(|root| root != path) {
            continue;
        }
        let runner = Runner {
            target: &target,
            trust_dir: trust,
        };
        let Ok(output) = runner.git(
            &path,
            &[
                "config",
                "--local",
                "--null",
                "--get-regexp",
                r"^remote\..*\.url$",
            ],
        ) else {
            failed = true;
            continue;
        };
        if !output.status.success() {
            // git config exits 1 when there are no matching keys.
            failed |= output.status.code() != Some(1);
            continue;
        }
        for entry in output.stdout.split(|byte| *byte == 0) {
            let Some((provider, repository)) = std::str::from_utf8(entry)
                .ok()
                .and_then(|entry| entry.split_once('\n'))
                .and_then(|(_, remote)| parse_remote(remote))
            else {
                continue;
            };
            sources.insert(IssueSource {
                provider,
                repository,
                root: path.clone(),
            });
        }
    }
    if failed && sources.is_empty() {
        return Err(GIT_DISCOVERY_ERROR.into());
    }
    Ok(sources)
}

#[tauri::command]
pub(crate) async fn detect_issue_sources(
    app: AppHandle,
    check_remote: Option<bool>,
    host: State<'_, Host>,
) -> Result<Vec<IssueSource>, String> {
    let workspace = host.lock()?.workspace()?.clone();
    let trust = app_data(&app)?.join("ssh");
    run_blocking(move || {
        Ok(
            discover(&workspace, &trust, None, check_remote == Some(true))?
                .into_iter()
                .collect(),
        )
    })
    .await
}

#[tauri::command]
pub(crate) async fn sync_issues(
    app: AppHandle,
    host: State<'_, Host>,
    source: IssueSource,
    linked_numbers: Vec<u64>,
) -> Result<Vec<Issue>, String> {
    if linked_numbers.len() > BATCH_SIZE
        || linked_numbers
            .iter()
            .any(|number| !(1..=MAX_ISSUE_NUMBER).contains(number))
    {
        return Err("Send at most 100 positive, safe integer issue numbers.".into());
    }
    let workspace = host.lock()?.workspace()?.clone();
    let data = app_data(&app)?;
    let trust = data.join("ssh");
    run_blocking(move || {
        let source = discover(&workspace, &trust, Some(&source.root), true)?
            .take(&source)
            .ok_or("This issue source is not a Git remote in the open workspace.")?;
        sync(&data, &source, linked_numbers.into_iter().collect())
    })
    .await
}

impl IssueSource {
    fn snapshot(&self, issue: ApiIssue) -> Option<Issue> {
        if issue.pull_request.is_some() || !(1..=MAX_ISSUE_NUMBER).contains(&issue.number) {
            return None;
        }
        let (host, prefix) = match self.provider {
            Provider::Github => ("github.com", "issues"),
            Provider::Gitlab => ("gitlab.com", "-/issues"),
            Provider::Bitbucket => return None,
        };
        Some(Issue {
            url: format!(
                "https://{host}/{}/{prefix}/{}",
                self.repository, issue.number
            ),
            number: issue.number,
            title: issue.title,
            description: issue.description.unwrap_or_default(),
            state: issue.state,
            updated_at: issue.updated_at,
        })
    }
}

/// Read-only requests through the app-managed CLI and its own sign-in.
struct Api {
    tool: cli::Tool,
    exe: PathBuf,
    app_data: PathBuf,
    deadline: Instant,
    /// The GitHub account that fits the repository owner, when it is not the active one.
    github_token: Option<String>,
}

impl Api {
    fn new(app_data: &Path, source: &IssueSource) -> Result<Self, String> {
        let tool = cli::Tool::for_provider(source.provider)
            .ok_or("Bitbucket Cloud retired its issue tracker. Issue sync is not supported.")?;
        let exe = cli::installed(app_data, tool).ok_or_else(|| {
            format!(
                "Sign in to {} in Settings → Todos to sync issues.",
                tool.service()
            )
        })?;
        Ok(Self {
            tool,
            exe,
            app_data: app_data.to_path_buf(),
            deadline: Instant::now() + SYNC_TIMEOUT,
            github_token: (source.provider == Provider::Github)
                .then(|| gh_account::repository_token(app_data, &source.repository))
                .flatten(),
        })
    }

    fn get(&self, endpoint: &str, include: bool) -> Result<Output, String> {
        let timeout = self.deadline.saturating_duration_since(Instant::now());
        if timeout.is_zero() {
            return Err("Issue sync timed out. Try again.".into());
        }
        let mut command = cli::sync_command(&self.app_data, self.tool, &self.exe)?;
        if let Some(token) = &self.github_token {
            command.env("GH_TOKEN", token);
        }
        command.args(["api", "--hostname", self.tool.host(), "--method", "GET"]);
        if include {
            command.arg("--include");
        }
        command.arg(endpoint);
        command_output(command, timeout.min(REQUEST_TIMEOUT)).map_err(|_| self.failure())
    }

    fn failure(&self) -> String {
        let name = self.tool.service();
        format!(
            "Could not sync issues from {name}. Check that you're signed in to {name} in Settings → Todos and that your account can access this repository."
        )
    }

    fn list(&self, endpoint: &str) -> Result<Vec<ApiIssue>, String> {
        let output = self.get(endpoint, false)?;
        if !output.status.success() {
            return Err(self.failure());
        }
        serde_json::from_slice(&output.stdout).map_err(|_| self.failure())
    }

    fn github_issue(&self, endpoint: &str) -> Result<Option<ApiIssue>, String> {
        let output = self.get(endpoint, true)?;
        if !output.status.success() {
            let status = output
                .stdout
                .split(|byte| *byte == b'\n')
                .next()
                .unwrap_or(&[]);
            if status.starts_with(b"HTTP/")
                && status.split(|byte| *byte == b' ').nth(1) == Some(b"404")
            {
                return Ok(None);
            }
            return Err(self.failure());
        }
        let bytes = &output.stdout;
        let body = bytes
            .windows(4)
            .position(|bytes| bytes == b"\r\n\r\n")
            .map(|offset| &bytes[offset + 4..])
            .or_else(|| {
                bytes
                    .windows(2)
                    .position(|bytes| bytes == b"\n\n")
                    .map(|offset| &bytes[offset + 2..])
            })
            .ok_or_else(|| self.failure())?;
        serde_json::from_slice(body)
            .map(Some)
            .map_err(|_| self.failure())
    }
}

fn sync(
    app_data: &Path,
    source: &IssueSource,
    mut linked: BTreeSet<u64>,
) -> Result<Vec<Issue>, String> {
    let (endpoint, open_filter) = match source.provider {
        Provider::Github => (format!("repos/{}/issues", source.repository), "state=open"),
        Provider::Gitlab => (
            format!(
                // aislop-ignore-next-line ai-slop/hardcoded-url -- pin the public GitLab API host for authenticated requests
                "https://{GITLAB_HOST}/api/v4/projects/{}/issues",
                source.repository.replace('/', "%2F")
            ),
            "state=opened&scope=all",
        ),
        Provider::Bitbucket => {
            return Err(
                "Bitbucket Cloud retired its issue tracker. Issue sync is not supported.".into(),
            );
        }
    };
    let api = Api::new(app_data, source)?;
    let mut issues: Vec<_> = api
        .list(&format!("{endpoint}?{open_filter}&per_page={BATCH_SIZE}"))?
        .into_iter()
        .take(BATCH_SIZE)
        .filter_map(|issue| source.snapshot(issue))
        .collect();
    for issue in &issues {
        linked.remove(&issue.number);
    }
    if linked.is_empty() {
        return Ok(issues);
    }
    if source.provider == Provider::Gitlab {
        let mut query = format!("{endpoint}?scope=all&per_page={BATCH_SIZE}");
        for number in &linked {
            query.push_str(&format!("&iids%5B%5D={number}"));
        }
        issues.extend(
            api.list(&query)?
                .into_iter()
                .filter(|issue| linked.remove(&issue.number))
                .filter_map(|issue| source.snapshot(issue)),
        );
    } else {
        let linked: Vec<_> = linked.into_iter().collect();
        // Bound both parallel requests and total waiting time for individual GitHub lookups.
        for numbers in linked.chunks(8) {
            let snapshots = std::thread::scope(|scope| {
                let requests: Vec<_> = numbers
                    .iter()
                    .map(|number| {
                        let endpoint = format!("{endpoint}/{number}");
                        let api = &api;
                        scope.spawn(move || {
                            api.github_issue(&endpoint)
                                .map(|issue| issue.filter(|issue| issue.number == *number))
                        })
                    })
                    .collect();
                requests
                    .into_iter()
                    .map(|request| request.join().map_err(|_| api.failure())?)
                    .collect::<Result<Vec<_>, String>>()
            })?;
            issues.extend(
                snapshots
                    .into_iter()
                    .flatten()
                    .filter_map(|issue| source.snapshot(issue)),
            );
        }
    }
    Ok(issues)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selects_only_supported_hosts_and_safe_paths_without_carrying_credentials() {
        let (provider, repo) = parse_remote("https://user:token@github.com/acme/demo.git").unwrap();
        assert!(provider == Provider::Github);
        assert_eq!(repo, "acme/demo");
        let (provider, repo) = parse_remote("git@gitlab.com:group/sub/demo.git").unwrap();
        assert!(provider == Provider::Gitlab);
        assert_eq!(repo, "group/sub/demo");
        let (provider, repo) = parse_remote("ssh://git@bitbucket.org/acme/demo.git").unwrap();
        assert!(provider == Provider::Bitbucket);
        assert_eq!(repo, "acme/demo");
        for remote in [
            "https://github.com.evil.example/acme/demo",
            "https://github.com@evil.example/acme/demo",
            "https://github.com/acme/demo?extra=value",
            "git@gitlab.com:group/../demo.git",
            "git@gitlab.com:group/demo%2Fextra.git",
        ] {
            assert!(parse_remote(remote).is_none(), "{remote}");
        }
    }

    #[test]
    fn retains_closed_github_issues_but_not_pull_requests() {
        let source = IssueSource {
            provider: Provider::Github,
            repository: "acme/demo".into(),
            root: "/checkout".into(),
        };
        let issues: Vec<ApiIssue> = serde_json::from_str(r#"[
            {"number":7,"title":"Done","body":null,"state":"closed","updated_at":"2026-02-01T00:00:00Z"},
            {"number":8,"title":"A PR","body":"text","state":"open","updated_at":"2026-02-01T00:00:00Z","pull_request":{}}
        ]"#).unwrap();
        let snapshots: Vec<_> = issues
            .into_iter()
            .filter_map(|issue| source.snapshot(issue))
            .collect();
        assert_eq!(snapshots.len(), 1);
        assert!(snapshots[0].state == IssueState::Closed);
        assert_eq!(snapshots[0].url, "https://github.com/acme/demo/issues/7");
    }
}
