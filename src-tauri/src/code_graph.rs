use crate::{
    Host, api_map, app_data, run_blocking, stack,
    stack_git::GitTarget,
    stack_target::{Runner, Target},
};
use serde::Serialize;
use std::path::Path;
use tauri::{AppHandle, State};

const MAX_FILES: usize = 20_000;
const MAX_HITS: usize = 12_000;
const MAX_TEXT: usize = 600;
const IMPORTS: &str = r#"^[[:space:]]*(import([[:space:]]|["'(])|from[[:space:]]|module[[:space:]]|export[[:space:]].*[[:space:]]from[[:space:]]|}[[:space:]]*from[[:space:]]|(pub(\([^)]*\))?[[:space:]]+)?(mod[[:space:]]+[^;]+;|use[[:space:]]+(crate|super)::))|(^|[^[:alnum:]_])(import|require)[[:space:]]*\(|^[[:space:]]*([[:alnum:]_.]+[[:space:]]+)?"[^"]+"[[:space:]]*(//.*)?$|"@/\*"|"\./src/\*"|"src/\*""#;
const SOURCES: &[&str] = &[
    "*.ts",
    "*.tsx",
    "*.mts",
    "*.cts",
    "*.js",
    "*.jsx",
    "*.mjs",
    "*.cjs",
    "*.rs",
    "*.py",
    "*.go",
    "go.mod",
    "tsconfig.json",
];
const EXCLUDES: &[&str] = &[
    ":(exclude,glob)**/*.min.js",
    ":(exclude,glob)**/*.map",
    ":(exclude,glob)**/*.lock",
    ":(exclude,glob)**/package-lock.json",
    ":(exclude,glob)**/npm-shrinkwrap.json",
    ":(exclude,glob)**/pnpm-lock.yaml",
    ":(exclude,glob)**/node_modules/**",
    ":(exclude,glob)**/dist/**",
    ":(exclude,glob)**/target/**",
];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ImportHit {
    file: String,
    line: u32,
    text: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RepoScan {
    label: String,
    target: String,
    path: String,
    files: Vec<String>,
    imports: Vec<ImportHit>,
    truncated: bool,
    error: Option<String>,
}

fn list_files(runner: &Runner<'_>, path: &str) -> Result<(Vec<String>, bool), String> {
    let args: Vec<_> = [
        "ls-files",
        "-z",
        "--cached",
        "--others",
        "--exclude-standard",
        "--",
        ".",
    ]
    .into_iter()
    .chain(EXCLUDES.iter().copied())
    .collect();
    let output = runner.git(path, &args)?;
    if !output.status.success() {
        let detail = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "Git could not list repository files: {}",
            detail.trim()
        ));
    }
    let raw = String::from_utf8_lossy(&output.stdout);
    let mut paths = raw.split_terminator('\0');
    let files = paths.by_ref().take(MAX_FILES).map(str::to_owned).collect();
    Ok((files, paths.next().is_some()))
}

// Git terminates paths and line numbers with NUL; paths may themselves contain newlines.
fn parse_imports(output: &[u8]) -> (Vec<ImportHit>, bool) {
    let output = String::from_utf8_lossy(output);
    let mut remaining = output.as_ref();
    let mut hits = Vec::new();
    while let Some((file, rest)) = remaining.split_once('\0') {
        let Some((line, rest)) = rest.split_once('\0') else {
            break;
        };
        let (text, next) = rest.split_once('\n').unwrap_or((rest, ""));
        remaining = next;
        let Ok(line) = line.parse() else { continue };
        if hits.len() == MAX_HITS {
            return (hits, true);
        }
        hits.push(ImportHit {
            file: file.into(),
            line,
            text: text.trim_end_matches('\r').chars().take(MAX_TEXT).collect(),
        });
    }
    (hits, false)
}

fn scan_repo(label: String, target: Target, path: String, trust: &Path) -> RepoScan {
    let runner = Runner {
        target: &target,
        trust_dir: trust,
    };
    let mut scan = RepoScan {
        label,
        target: stack::target_label(&target),
        path,
        files: Vec::new(),
        imports: Vec::new(),
        truncated: false,
        error: None,
    };
    match list_files(&runner, &scan.path) {
        Ok((files, truncated)) => {
            scan.files = files;
            scan.truncated = truncated;
        }
        Err(error) => {
            scan.error = Some(error);
            return scan;
        }
    }
    let args: Vec<_> = [
        "grep",
        "-n",
        "-I",
        "--untracked",
        "--no-color",
        "-z",
        "-E",
        "-e",
        IMPORTS,
        "--",
    ]
    .into_iter()
    .chain(SOURCES.iter().copied())
    .chain(EXCLUDES.iter().copied())
    .collect();
    match api_map::grep(&runner, &scan.path, &args) {
        Ok(output) => {
            let (imports, truncated) = parse_imports(&output);
            scan.imports = imports;
            scan.truncated |= truncated;
        }
        Err(error) => scan.error = Some(error),
    }
    scan
}

#[tauri::command]
pub(crate) async fn scan_code_graph(
    app: AppHandle,
    host: State<'_, Host>,
) -> Result<Vec<RepoScan>, String> {
    let workspace = host.lock()?.workspace()?.clone();
    let trust = app_data(&app)?.join("ssh");
    run_blocking(move || {
        let repos = api_map::repos(&workspace)?;
        std::thread::scope(|scope| {
            let jobs: Vec<_> = repos
                .into_iter()
                .map(|(label, target, path)| {
                    let trust = &trust;
                    scope.spawn(move || scan_repo(label, target, path, trust))
                })
                .collect();
            jobs.into_iter()
                .map(|job| {
                    job.join()
                        .map_err(|_| "Repository scan stopped unexpectedly.".to_owned())
                })
                .collect()
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_nul_delimited_paths_and_line_numbers() {
        let (hits, truncated) = parse_imports(
            b"src/a\nb.ts\x0012\x00import './a'\r\nsrc/lib.rs\x003\x00mod ui;\nsrc/incomplete",
        );
        assert!(!truncated);
        assert_eq!(hits.len(), 2);
        assert_eq!((hits[0].file.as_str(), hits[0].line), ("src/a\nb.ts", 12));
        assert_eq!(hits[0].text, "import './a'");
        assert_eq!((hits[1].file.as_str(), hits[1].line), ("src/lib.rs", 3));
    }
}
