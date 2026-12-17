use crate::{
    Host, run_blocking,
    session_store::app_data,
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
const CALLS: &str =
    r"((fetch|invoke)|\.(fetchJSON|fetchRaw|fetchBlob|sendMultipartFormData))[[:space:]]*[<(]";
const COMMANDS: &str = r"#\[tauri::command";
const ROUTES: &str = r#"\.(get|post|put|patch|delete|all|route|api_route|HandleFunc|Handle|GET|POST|PUT|PATCH|DELETE|Get|Post|Put|Patch|Delete)\([[:space:]]*f?["'`]"#;
const FRAMEWORK_ROUTES: &str = r#"(@(Controller|Get|Post|Put|Patch|Delete|All)\b|\.setGlobalPrefix[[:space:]]*\(|\.createCoreRouter[[:space:]]*\(|"(pluralName|kind)"[[:space:]]*:|\b(method|path)[[:space:]]*:[[:space:]]*["'](GET|POST|PUT|PATCH|DELETE|/))"#;
// Search for literal calls only in files that also build parameterized URLs.
const HELPER_URL: &str = r"`\$\{[^}]+\}/\$\{[[:alpha:]_$][[:alnum:]_$]*\}[?`#]";
const HELPER_CALL: &str = r#"\b[[:alpha:]_$][[:alnum:]_$]*(<[^()]*>)?\([[:space:]]*["'`]"#;
const EXCLUDES: [&str; 6] = [
    ":(exclude)*.md",
    ":(exclude)*.mdx",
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
fn parse(output: &[u8], hits: &mut Vec<Hit>, context: bool) -> bool {
    let output = String::from_utf8_lossy(output);
    let mut remaining = output.as_ref();
    let mut previous = None;
    while let Some((file, rest)) = remaining.split_once('\0') {
        let Some((line, rest)) = rest.split_once('\0') else {
            break;
        };
        let (text, next) = rest.split_once('\n').unwrap_or((rest, ""));
        remaining = next;
        let Ok(line) = line.parse() else { continue };
        // Git inserts "--\n" between context groups, but it can also start a filename.
        let file = if context && previous.is_some_and(|path| path != file) {
            file.strip_prefix("--\n").unwrap_or(file)
        } else {
            file
        };
        previous = Some(file);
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
        .chain(["-E", "-e", ROUTES, "-e", FRAMEWORK_ROUTES, "--", "."])
        .chain(EXCLUDES)
        .collect();
    let calls: Vec<&str> = base
        .into_iter()
        .chain(["-E", "-A5", "-e", CALLS, "-e", COMMANDS, "--", "."])
        .chain(EXCLUDES)
        .collect();
    let helpers: Vec<&str> = base
        .into_iter()
        .chain([
            "-E",
            "-C5",
            "--all-match",
            "-e",
            HELPER_URL,
            "-e",
            HELPER_CALL,
            "--",
            ":(glob)**/*.ts",
            ":(glob)**/*.tsx",
            ":(glob)**/*.js",
            ":(glob)**/*.jsx",
        ])
        .chain(EXCLUDES)
        .collect();
    let mut hits = Vec::new();
    let result = (|| {
        if parse(&grep(&runner, &path, &routes)?, &mut hits, false)
            || parse(&grep(&runner, &path, &calls)?, &mut hits, true)
        {
            return Ok(true);
        }
        Ok(parse(&grep(&runner, &path, &helpers)?, &mut hits, true))
    })();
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

pub(crate) type Repo = (String, Target, String);

/// The open workspace's repositories as (label, target, checkout path).
pub fn repos(workspace: &Workspace) -> Result<Vec<Repo>, String> {
    if workspace.stack_name.is_some() {
        return stack::repos(workspace);
    }
    Ok(vec![checkout_repo(&workspace.root)?])
}

pub(crate) fn checkout_repo(root: &Path) -> Result<Repo, String> {
    let path = root.to_string_lossy().into_owned();
    let label = root
        .file_name()
        .map_or_else(|| path.clone(), |name| name.to_string_lossy().into_owned());
    // Run Git inside WSL or on the SSH machine, where the checkout's owner and config live.
    if let Some((distro, linux)) = crate::remote_server::wsl_location(root) {
        return Ok((label, Target::Wsl { distro }, linux));
    }
    if let Some((target, linux)) = crate::remote_server::ssh_workspace::target_for(root)? {
        return Ok((label, target, linux));
    }
    Ok((label, Target::Local, path))
}

#[tauri::command]
pub async fn scan_api_map(
    app: tauri::AppHandle,
    host: tauri::State<'_, Host>,
) -> Result<Vec<RepoScan>, String> {
    let workspace = host.lock()?.workspace()?.clone();
    let trust = app_data(&app)?.join("ssh");
    run_blocking(move || scan(&workspace, &trust)).await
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
        let output = b"src/a\nb.ts\x0012\x00fetch('/x')\r\n--\n--\nb.rs\x003\x00fn ping() {\n--\nb.rs\x004\x00}\n";
        assert!(!parse(output, &mut hits, true));
        assert_eq!(hits.len(), 3);
        assert_eq!(hits[0].file, "src/a\nb.ts");
        assert_eq!((hits[0].line, hits[0].text.as_str()), (12, "fetch('/x')"));
        assert_eq!((hits[1].file.as_str(), hits[1].line), ("--\nb.rs", 3));
        assert_eq!((hits[2].file.as_str(), hits[2].line), ("--\nb.rs", 4));
    }
}
