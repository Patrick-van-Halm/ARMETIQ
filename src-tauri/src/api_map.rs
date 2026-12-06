use crate::{
    stack,
    stack_git::GitTarget,
    stack_target::{Runner, Target},
    workspace::Workspace,
};
use serde::Serialize;
use std::path::Path;

const MAX_HITS: usize = 12_000;
const MAX_TEXT: usize = 300;
// Coarse filters; the UI parses each line precisely. POSIX classes keep Git's regex portable.
// Calls and Tauri commands keep five following lines for wrapped arguments and options.
const CALLS: &str = r"(fetch|invoke)[[:space:]]*[<(]";
const COMMANDS: &str = r"#\[tauri::command";
const ROUTES: &str = r#"\.(get|post|put|patch|delete|all|route|api_route|HandleFunc|Handle|GET|POST|PUT|PATCH|DELETE|Get|Post|Put|Patch|Delete)\([[:space:]]*f?["'`]"#;
const EXCLUDES: [&str; 4] = [
    ":(exclude)*.min.js",
    ":(exclude)*.map",
    ":(exclude)*.lock",
    ":(exclude)package-lock.json",
];

#[derive(Serialize)]
pub struct Hit {
    file: String,
    line: u32,
    text: String,
}

#[derive(Serialize)]
pub struct RepoScan {
    label: String,
    target: String,
    path: String,
    hits: Vec<Hit>,
    truncated: bool,
    error: Option<String>,
}

pub(crate) fn grep(runner: &Runner<'_>, path: &str, args: &[&str]) -> Result<Vec<u8>, String> {
    let output = runner.git(path, args)?;
    match output.status.code() {
        Some(0) => Ok(output.stdout),
        Some(1) if output.stderr.is_empty() => Ok(Vec::new()),
        _ => {
            let detail = String::from_utf8_lossy(&output.stderr);
            let detail = detail.trim();
            Err(if detail.is_empty() {
                "Git could not search this repository.".into()
            } else {
                format!("Git could not search this repository: {detail}")
            })
        }
    }
}

// `git grep -z` prints `file\0line\0text` for matches and context lines alike.
fn parse(output: &[u8], hits: &mut Vec<Hit>) -> bool {
    for row in String::from_utf8_lossy(output).lines() {
        let mut parts = row.splitn(3, '\0');
        let (Some(file), Some(line), Some(text)) = (parts.next(), parts.next(), parts.next())
        else {
            continue;
        };
        let Ok(line) = line.parse() else { continue };
        if hits.len() >= MAX_HITS {
            return true;
        }
        hits.push(Hit {
            file: file.to_owned(),
            line,
            text: text.trim_end_matches('\r').chars().take(MAX_TEXT).collect(),
        });
    }
    false
}

fn scan_repo(label: String, target: Target, path: String, trust: &Path) -> RepoScan {
    let runner = Runner {
        target: &target,
        trust_dir: trust,
    };
    let base = ["grep", "-n", "-I", "--untracked", "--no-color", "-z"];
    let routes: Vec<&str> = base
        .into_iter()
        .chain(["-E", "-e", ROUTES, "--", "."])
        .chain(EXCLUDES)
        .collect();
    let calls: Vec<&str> = base
        .into_iter()
        .chain(["-E", "-A5", "-e", CALLS, "-e", COMMANDS, "--", "."])
        .chain(EXCLUDES)
        .collect();
    let mut hits = Vec::new();
    let result = grep(&runner, &path, &routes).and_then(|routes| {
        let calls = grep(&runner, &path, &calls)?;
        Ok(parse(&routes, &mut hits) || parse(&calls, &mut hits))
    });
    let (truncated, error) = match result {
        Ok(truncated) => (truncated, None),
        Err(error) => {
            hits.clear();
            (false, Some(error))
        }
    };
    RepoScan {
        label,
        target: stack::target_label(&target),
        path,
        hits,
        truncated,
        error,
    }
}

/// The open workspace's repositories as (label, target, checkout path).
pub fn repos(workspace: &Workspace) -> Result<Vec<(String, Target, String)>, String> {
    if workspace.stack_name.is_some() {
        return stack::repos(workspace);
    }
    let path = workspace.root.to_string_lossy().into_owned();
    let label = workspace
        .root
        .file_name()
        .map_or_else(|| path.clone(), |name| name.to_string_lossy().into_owned());
    Ok(vec![(label, Target::Local, path)])
}

/// Finds API routes, HTTP calls, and Tauri commands in each repository of the open workspace.
pub fn scan(workspace: &Workspace, trust: &Path) -> Result<Vec<RepoScan>, String> {
    let repos = repos(workspace)?;
    Ok(std::thread::scope(|scope| {
        let jobs: Vec<_> = repos
            .into_iter()
            .map(|(label, target, path)| scope.spawn(move || scan_repo(label, target, path, trust)))
            .collect();
        jobs.into_iter()
            .map(|job| {
                job.join().unwrap_or_else(|_| RepoScan {
                    label: String::new(),
                    target: String::new(),
                    path: String::new(),
                    hits: Vec::new(),
                    truncated: false,
                    error: Some("Repository scan stopped unexpectedly.".into()),
                })
            })
            .collect()
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_matches_and_context_lines() {
        let mut hits = Vec::new();
        let output = b"src/a.ts\x0012\x00fetch('/x')\r\n--\nsrc/b.rs\x003\x00fn ping() {\n";
        assert!(!parse(output, &mut hits));
        assert_eq!(hits.len(), 2);
        assert_eq!((hits[0].line, hits[0].text.as_str()), (12, "fetch('/x')"));
        assert_eq!((hits[1].file.as_str(), hits[1].line), ("src/b.rs", 3));
    }
}
