use std::{path::Path, process::Output};

use serde::Serialize;

use crate::{
    stack_git::GitTarget,
    stack_target::{Runner, Target},
    workspace::Workspace,
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryStatus {
    label: String,
    path: String,
    environment: String,
    remote: bool,
    #[serde(flatten)]
    availability: Availability,
}

#[derive(Serialize)]
#[serde(tag = "availability", rename_all = "camelCase")]
enum Availability {
    NotChecked,
    Unavailable { detail: String },
    Available(Status),
}

#[derive(Default, Debug, PartialEq, Serialize)]
struct Status {
    branch: Option<String>,
    upstream: Option<String>,
    ahead: u64,
    behind: u64,
    changed: usize,
}

pub(super) fn overview(
    workspace: &Workspace,
    trust_dir: &Path,
    check_remote: bool,
) -> Result<Vec<RepositoryStatus>, String> {
    let repos = crate::stack::file_repos(workspace)?;
    // One slow or disconnected target must not prevent the others from being checked.
    std::thread::scope(|scope| {
        let pending: Vec<_> = repos
            .into_iter()
            .map(|(label, target, path)| {
                scope.spawn(move || {
                    let remote = !matches!(target, Target::Local);
                    let availability = if remote && !check_remote {
                        Availability::NotChecked
                    } else {
                        let runner = Runner {
                            target: &target,
                            trust_dir,
                        };
                        match status(&runner, &path) {
                            Ok(status) => Availability::Available(status),
                            Err(detail) => Availability::Unavailable { detail },
                        }
                    };
                    RepositoryStatus {
                        label,
                        path,
                        environment: crate::stack::target_label(&target),
                        remote,
                        availability,
                    }
                })
            })
            .collect();
        pending
            .into_iter()
            .map(|worker| {
                worker
                    .join()
                    .map_err(|_| "Could not check stack status.".into())
            })
            .collect()
    })
}

fn checked(output: Output) -> Result<Vec<u8>, String> {
    if output.status.success() {
        return Ok(output.stdout);
    }
    let detail: String = String::from_utf8_lossy(&output.stderr)
        .trim()
        .chars()
        .take(500)
        .collect();
    Err(if detail.is_empty() {
        "Git could not open this checkout.".into()
    } else {
        detail
    })
}

fn status(runner: &impl GitTarget, path: &str) -> Result<Status, String> {
    let root = checked(runner.git(path, &["rev-parse", "--show-prefix"])?)?;
    if !root.iter().all(u8::is_ascii_whitespace) {
        return Err("The saved folder is no longer the root of a Git checkout.".into());
    }
    let output = checked(runner.git(
        path,
        &[
            "--no-optional-locks",
            "-c",
            "core.fsmonitor=false",
            "status",
            "--porcelain=v2",
            "--branch",
            "--ahead-behind",
            "--no-renames",
            "--untracked-files=all",
            "-z",
        ],
    )?)?;
    Ok(parse(&output))
}

fn parse(output: &[u8]) -> Status {
    let mut status = Status::default();
    for record in output.split(|byte| *byte == 0) {
        if let Some(head) = record.strip_prefix(b"# branch.head ") {
            if head != b"(detached)" {
                status.branch = Some(String::from_utf8_lossy(head).into_owned());
            }
        } else if let Some(upstream) = record.strip_prefix(b"# branch.upstream ") {
            status.upstream = Some(String::from_utf8_lossy(upstream).into_owned());
        } else if let Some(counts) = record.strip_prefix(b"# branch.ab ") {
            let counts = String::from_utf8_lossy(counts);
            if let Some((ahead, behind)) = counts.split_once(" -") {
                status.ahead = ahead.trim_start_matches('+').parse().unwrap_or_default();
                status.behind = behind.parse().unwrap_or_default();
            }
        } else if record.starts_with(b"1 ")
            || record.starts_with(b"u ")
            || record.starts_with(b"? ")
        {
            status.changed += 1;
        }
    }
    status
}

#[cfg(test)]
mod tests {
    use super::{Status, parse};

    #[test]
    fn porcelain_keeps_file_names_out_of_branch_and_upstream_status() {
        assert_eq!(
            parse(b"# branch.head work\0# branch.upstream origin/work\0# branch.ab +2 -3\0? two\n# branch.head fake\0u conflict\0"),
            Status {
                branch: Some("work".into()),
                upstream: Some("origin/work".into()),
                ahead: 2,
                behind: 3,
                changed: 2,
            }
        );
    }
}
