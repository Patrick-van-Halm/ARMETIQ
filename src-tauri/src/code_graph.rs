use crate::{
    Host, api_map, app_data, run_blocking, stack,
    stack_git::GitTarget,
    stack_target::{Runner, Target},
};
use serde::Serialize;
use std::{collections::HashSet, path::Path};
use tauri::{AppHandle, State};

mod agent;
mod ecosystems;
mod npm_dependencies;
mod registry_dependencies;
mod relationships;

pub(crate) use agent::dispatch_helper;
pub(crate) use relationships::nested_members;

const MAX_FILES: usize = 20_000;
const MAX_HITS: usize = 12_000;
const MAX_TEXT: usize = 600;
const IMPORTS: &str = r##"^[[:space:]]*(import([[:space:]]|["'(])|from[[:space:]]|module[[:space:]]|export[[:space:]].*[[:space:]]from[[:space:]]|}[[:space:]]*from[[:space:]]|(pub(\([^)]*\))?[[:space:]]+)?(mod[[:space:]]+[^;]+;|use[[:space:]]+(crate|super)[[:space:]]*::))|(^|[^[:alnum:]_$])(import|require)[[:space:]]*\(|(^|[^[:alnum:]_])include_str[[:space:]]*!|/\*|\*/|`|(^|[^[:alnum:]_])(br|cr|r)#*"|"#+|\\$|^[[:space:]]*([[:alnum:]_.]+[[:space:]]+)?"[^"]+"[[:space:]]*(//.*)?$|"@/\*"|"\./src/\*"|"src/\*""##;
// Ask for context only where a dependency may continue; doing so for every match
// can spend the hit budget on unrelated source instead of import candidates.
const MULTILINE_IMPORTS: &str = r#"^[[:space:]]*((pub(\([^)]*\))?[[:space:]]+)?use[[:space:]]+(crate|super)[[:space:]]*::[^;]*|(import|export)[[:space:]]+(type[[:space:]]*)?\{[^"';]*)$|(^|[^[:alnum:]_$])(import|require)[[:space:]]*(\([^);]*)?$|(^|[^[:alnum:]_])include_str[[:space:]]*![[:space:]]*(\([^);]*)?$"#;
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
    relationships: Vec<relationships::Relationship>,
    external_packages: Vec<relationships::ExternalPackage>,
    #[serde(skip)]
    metadata: relationships::Metadata,
    truncated: bool,
    error: Option<String>,
}

fn list_files(runner: &Runner<'_>, path: &str) -> Result<(Vec<String>, bool), String> {
    let args: Vec<_> = [
        "ls-files",
        "-z",
        "-t",
        "--cached",
        "--deleted",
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
    let entries = || {
        raw.split_terminator('\0')
            .filter_map(|row| row.split_once(' '))
    };
    let deleted: HashSet<_> = entries()
        .filter_map(|(tag, path)| (tag == "R").then_some(path))
        .collect();
    let mut paths = entries().filter_map(|(tag, path)| {
        (matches!(tag, "H" | "?") && !deleted.contains(path)).then_some(path)
    });
    let files = paths.by_ref().take(MAX_FILES).map(str::to_owned).collect();
    Ok((files, paths.next().is_some()))
}

// Git terminates paths and line numbers with NUL; paths may themselves contain newlines.
fn parse_imports(output: &[u8], context_files: Option<&HashSet<&str>>) -> (Vec<ImportHit>, bool) {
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
        // `git grep -z -A` uses the same NUL-delimited records for context;
        // disjoint groups are separated by a standalone `--` line.
        let file = if let Some(files) = context_files {
            match file.strip_prefix("--\n") {
                Some(path) if files.contains(path) && !files.contains(file) => path,
                Some(path) if files.contains(path) => continue,
                _ => file,
            }
        } else {
            file
        };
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

fn check_checkout(runner: &Runner<'_>, path: &str) -> Result<(), String> {
    let absolute = match runner.target {
        Target::Local => Path::new(path).is_absolute(),
        _ => path.starts_with('/'),
    };
    if !absolute {
        return Err("Repository checkout path is not absolute.".into());
    }
    if matches!(runner.target, Target::Ssh { .. }) && !runner.trust_dir.is_absolute() {
        return Err("The session's SSH trust directory is unavailable.".into());
    }
    // Do not let Git discover a parent checkout when a configured root is missing or wrong.
    let output = runner.git(
        path,
        &["rev-parse", "--show-prefix", "--is-inside-work-tree"],
    )?;
    if output.status.success()
        && String::from_utf8_lossy(&output.stdout)
            .lines()
            .eq(["", "true"])
    {
        return Ok(());
    }
    let detail = String::from_utf8_lossy(&output.stderr);
    Err(if detail.trim().is_empty() {
        "The session path is not the root of a Git checkout.".into()
    } else {
        format!("Could not inspect the Git checkout: {}", detail.trim())
    })
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ScanMode {
    Connections,
    Dependencies,
    Full,
}

fn scan_repo(
    label: String,
    target: Target,
    path: String,
    trust: &Path,
    stack: bool,
    mode: ScanMode,
) -> RepoScan {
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
        relationships: Vec::new(),
        external_packages: Vec::new(),
        metadata: relationships::Metadata::default(),
        truncated: false,
        error: None,
    };
    if mode != ScanMode::Full
        && let Err(error) = check_checkout(&runner, &scan.path)
    {
        scan.error = Some(error);
        return scan;
    }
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
    (scan.metadata, scan.external_packages) =
        relationships::Metadata::read(&runner, &scan.path, &scan.files, stack, mode);
    if mode != ScanMode::Full {
        return scan;
    }
    if let Err(error) = scan_imports(&runner, &mut scan) {
        scan.error = Some(error);
    }
    scan
}

fn scan_imports(runner: &Runner<'_>, scan: &mut RepoScan) -> Result<(), String> {
    let grep = |pattern, context| {
        let args: Vec<_> = ["grep", "-n", "-I", "--untracked", "--no-color", "-z", "-E"]
            .into_iter()
            .chain(context)
            .chain(["-e", pattern, "--"])
            .chain(SOURCES.iter().copied())
            .chain(EXCLUDES.iter().copied())
            .collect();
        api_map::grep(runner, &scan.path, &args)
    };
    let (mut imports, mut truncated) = parse_imports(&grep(IMPORTS, None)?, None);
    if imports.len() < MAX_HITS {
        let output = grep(MULTILINE_IMPORTS, Some("-A8"))?;
        let files = scan.files.iter().map(String::as_str).collect();
        let (context, context_truncated) = parse_imports(&output, Some(&files));
        let mut seen: HashSet<_> = imports
            .iter()
            .map(|hit| (hit.file.clone(), hit.line))
            .collect();
        truncated |= context_truncated;
        for hit in context {
            if seen.insert((hit.file.clone(), hit.line)) {
                if imports.len() == MAX_HITS {
                    truncated = true;
                    break;
                }
                imports.push(hit);
            }
        }
    } else {
        truncated = true;
    }
    scan.imports = imports;
    scan.truncated |= truncated;
    Ok(())
}

#[tauri::command]
pub(crate) async fn scan_code_graph(
    app: AppHandle,
    host: State<'_, Host>,
) -> Result<Vec<RepoScan>, String> {
    let workspace = host.lock()?.workspace()?.clone();
    let trust = app_data(&app)?.join("ssh");
    run_blocking(move || scan_repos(api_map::repos(&workspace)?, &trust, ScanMode::Full)).await
}

fn scan_repos(
    repos: Vec<api_map::Repo>,
    trust: &Path,
    mode: ScanMode,
) -> Result<Vec<RepoScan>, String> {
    let stack = repos.len() > 1;
    std::thread::scope(|scope| {
        let jobs: Vec<_> = repos
            .into_iter()
            .map(|(label, target, path)| {
                scope.spawn(move || scan_repo(label, target, path, trust, stack, mode))
            })
            .collect();
        let mut scans = jobs
            .into_iter()
            .map(|job| {
                job.join()
                    .map_err(|_| "Repository scan stopped unexpectedly.".to_owned())
            })
            .collect::<Result<Vec<_>, _>>()?;
        relationships::connect(&mut scans);
        Ok(scans)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn connects_stack_members_to_submodules_and_packages_checked_out_separately() {
        let temp = tempfile::tempdir().unwrap();
        let runner = Runner {
            target: &Target::Local,
            trust_dir: temp.path(),
        };
        let setup = |name: &str, origin: &str| {
            let root = temp.path().join(name);
            fs::create_dir(&root).unwrap();
            let path = root.to_str().unwrap();
            for args in [&["init", "-q"][..], &["remote", "add", "origin", origin]] {
                assert!(runner.git(path, args).unwrap().status.success());
            }
            root
        };
        let parent = setup("app", "https://example.test/team/app.git");
        let child = setup("shared", "git@example.test:team/shared.git");
        fs::write(
            parent.join(".gitmodules"),
            "[submodule \"dependency\"]\npath = dependencies/@team/shared\nurl = ../shared.git\n",
        )
        .unwrap();
        fs::write(
            parent.join("package.json"),
            r#"{"workspaces":["dependencies/**","packages/*","!packages/skip"],"devDependencies":{"alias":"npm:@team/shared@^1"},"dependencies":{"external-example":"^1.0.0"}}"#,
        )
        .unwrap();
        fs::write(
            parent.join("package-lock.json"),
            r#"{"lockfileVersion":3,"packages":{"":{"dependencies":{"external-example":"^1.0.0"}},"node_modules/external-example":{"version":"1.2.3"}}}"#,
        )
        .unwrap();
        fs::write(child.join("package.json"), r#"{"name":"@team/shared"}"#).unwrap();
        for folder in ["packages/vendor", "packages/skip", "unlisted/copy"] {
            fs::create_dir_all(parent.join(folder)).unwrap();
            fs::write(
                parent.join(folder).join("package.json"),
                r#"{"name":"@team/shared","version":"0.1.0"}"#,
            )
            .unwrap();
        }
        let gitlink = "160000,1234567890123456789012345678901234567890,dependencies/@team/shared";
        assert!(
            runner
                .git(
                    parent.to_str().unwrap(),
                    &["update-index", "--add", "--cacheinfo", gitlink]
                )
                .unwrap()
                .status
                .success()
        );
        let repos = [&parent, &child].map(|root| {
            (
                root.file_name().unwrap().to_string_lossy().into_owned(),
                Target::Local,
                root.to_string_lossy().into_owned(),
            )
        });
        let nested = nested_members(repos.to_vec(), 0, temp.path()).unwrap();
        assert_eq!(
            serde_json::to_value(nested).unwrap(),
            serde_json::json!([
                { "path": "dependencies/@team/shared", "member": 1, "gitlink": true },
                { "path": "packages/vendor", "member": 1, "gitlink": false }
            ])
        );

        let mut scans = [parent, child].map(|root| {
            let label = root.file_name().unwrap().to_string_lossy().into_owned();
            scan_repo(
                label,
                Target::Local,
                root.to_string_lossy().into_owned(),
                temp.path(),
                true,
                ScanMode::Full,
            )
        });
        relationships::connect(&mut scans);

        let actual = serde_json::to_value(&scans).unwrap();
        assert_eq!(
            actual[0]["relationships"],
            serde_json::json!([
                { "repo": 1, "kind": "Submodule" },
                { "repo": 1, "kind": "Workspace" },
                { "repo": 1, "kind": "Npm" }
            ])
        );
        assert_eq!(actual[1]["relationships"], serde_json::json!([]));
        assert_eq!(
            actual[0]["externalPackages"],
            serde_json::json!([{
                "ecosystem": "Npm", "name": "external-example", "version": "1.2.3", "spec": "^1.0.0"
            }])
        );
    }

    #[test]
    fn parses_nul_delimited_paths_and_line_numbers() {
        let (hits, truncated) = parse_imports(
            b"src/a\nb.ts\x0012\x00import './a'\r\nsrc/lib.rs\x003\x00mod ui;\nsrc/incomplete",
            None,
        );
        assert!(!truncated);
        assert_eq!(hits.len(), 2);
        assert_eq!((hits[0].file.as_str(), hits[0].line), ("src/a\nb.ts", 12));
        assert_eq!(hits[0].text, "import './a'");
        assert_eq!((hits[1].file.as_str(), hits[1].line), ("src/lib.rs", 3));
    }
}
