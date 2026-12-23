use super::{RepoScan, ScanMode, relationships::Kind, scan_repos};
use crate::{
    api_map::{self, Repo},
    stack,
};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use std::{
    ffi::OsStr,
    io::{self, Read},
    path::{Path, PathBuf},
};

const REQUEST_LIMIT: u64 = 65_536;
const TEXT_LIMIT: usize = 5_000;
const ROW_LIMIT: usize = 3_000;

#[derive(Default, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Section {
    #[default]
    Overview,
    Dependencies,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    cwd: Option<PathBuf>,
    stack_manifest: Option<PathBuf>,
    trust_dir: Option<PathBuf>,
    project: Option<String>,
    #[serde(default)]
    section: Section,
    query: Option<String>,
    #[serde(default)]
    offset: usize,
}

struct SessionPaths {
    cwd: PathBuf,
    manifest: Option<PathBuf>,
    trust: Option<PathBuf>,
}

impl SessionPaths {
    fn resolve(
        request: &Request,
        host_path: impl Fn(&str) -> Option<PathBuf>,
    ) -> Result<Self, String> {
        if let Some(cwd) = host_path("ARMETIQ_GRAPH_CWD") {
            return Ok(Self {
                cwd,
                manifest: host_path("ARMETIQ_GRAPH_MANIFEST"),
                trust: host_path("ARMETIQ_GRAPH_TRUST_DIR"),
            });
        }
        Ok(Self {
            cwd: request
                .cwd
                .clone()
                .ok_or("Session checkout is unavailable.")?,
            manifest: request.stack_manifest.clone(),
            trust: request.trust_dir.clone(),
        })
    }
}

#[derive(Serialize)]
#[serde(untagged)]
enum Response {
    Page {
        text: String,
        #[serde(rename = "nextOffset", skip_serializing_if = "Option::is_none")]
        next_offset: Option<usize>,
    },
    Error {
        error: String,
    },
}

pub(crate) fn dispatch_helper() -> bool {
    if !std::env::args_os()
        .skip(1)
        .eq([OsStr::new("--armetiq-code-graph")])
    {
        return false;
    }
    let response = read_request(io::stdin().lock()).and_then(|request| {
        let host_path = |name: &str| std::env::var_os(name).map(PathBuf::from);
        if let Some(repo) = std::env::var_os("ARMETIQ_GRAPH_REPO") {
            let repo: Repo = serde_json::from_slice(repo.as_encoded_bytes())
                .map_err(|_| "The Code Graph checkout is invalid.")?;
            let trust = host_path("ARMETIQ_GRAPH_TRUST_DIR")
                .filter(|path| path.is_absolute())
                .ok_or("The Code Graph SSH trust directory is unavailable.")?;
            return scan(request, vec![repo], &trust);
        }
        run(request, host_path)
    });
    let response = response.unwrap_or_else(|error| Response::Error {
        error: shorten(&error, TEXT_LIMIT).into_owned(),
    });
    match serde_json::to_string(&response) {
        Ok(json) => println!("{json}"),
        Err(_) => println!(r#"{{"error":"Could not encode Code Graph response."}}"#),
    }
    true
}

fn read_request(input: impl Read) -> Result<Request, String> {
    let mut bytes = Vec::new();
    input
        .take(REQUEST_LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("Could not read Code Graph request: {error}"))?;
    if bytes.len() as u64 > REQUEST_LIMIT {
        return Err("Code Graph request is too large.".into());
    }
    let request: Request = serde_json::from_slice(&bytes)
        .map_err(|error| format!("Invalid Code Graph request: {error}"))?;
    if request.offset > 100_000
        || request
            .project
            .as_ref()
            .is_some_and(|s| s.trim().is_empty() || s.encode_utf16().count() > 256)
        || request
            .query
            .as_ref()
            .is_some_and(|s| s.encode_utf16().count() > 256)
    {
        return Err("Invalid Code Graph project, query or offset.".into());
    }
    Ok(request)
}

fn select_project(repos: &[Repo], ids: &[String], project: &str) -> Result<usize, String> {
    if let Some(index) = ids.iter().position(|id| id == project) {
        return Ok(index);
    }
    let mut labels = repos
        .iter()
        .enumerate()
        .filter(|(_, repo)| repo.0 == project);
    match (labels.next(), labels.next()) {
        (Some((index, _)), None) => Ok(index),
        (Some(_), Some(_)) => Err(format!(
            "Multiple projects have that label. Use an ID: {}",
            shorten(&ids.join(", "), 1000)
        )),
        _ => Err(format!(
            "Unknown project. Use a label or ID: {}",
            shorten(&ids.join(", "), 1000)
        )),
    }
}

fn run(request: Request, host_path: impl Fn(&str) -> Option<PathBuf>) -> Result<Response, String> {
    let paths = SessionPaths::resolve(&request, host_path)?;
    if !paths.cwd.is_absolute() || paths.trust.as_ref().is_some_and(|path| !path.is_absolute()) {
        return Err("Session checkout and SSH trust paths must be absolute.".into());
    }
    let repos = match &paths.manifest {
        Some(manifest) => stack::manifest_repos(&paths.cwd, manifest)?,
        None => vec![api_map::checkout_repo(&paths.cwd)?],
    };
    let trust = paths.trust.as_deref().unwrap_or_else(|| Path::new(""));
    scan(request, repos, trust)
}

fn scan(request: Request, repos: Vec<Repo>, trust: &Path) -> Result<Response, String> {
    if repos.is_empty() {
        return Err("The stack has no repositories.".into());
    }
    let ids: Vec<_> = repos
        .iter()
        .enumerate()
        .map(|(i, repo)| format!("{}:{}", i + 1, repo.0))
        .collect();
    let selected = request
        .project
        .as_deref()
        .map(|name| select_project(&repos, &ids, name))
        .transpose()?;
    let query = request
        .query
        .as_deref()
        .unwrap_or_default()
        .trim()
        .to_lowercase();
    let mut rows = Vec::new();
    let mut diagnostics = Vec::new();
    let header = match request.section {
        Section::Overview => "Repository connections (inferred from repository metadata):",
        Section::Dependencies => {
            "External dependencies by project. Exact versions use available lockfiles or exact declarations; links are not checked:"
        }
    };
    let accepts = |index| selected.is_none_or(|selected| selected == index);
    let mode = match request.section {
        Section::Overview => ScanMode::Connections,
        Section::Dependencies => ScanMode::Dependencies { selected },
    };
    let scans = scan_repos(repos, trust, mode)?;
    let no_links = scans.len() == 1
        && matches!(request.section, Section::Overview)
        && scans[0].relationships.is_empty();
    let failed = scans
        .iter()
        .enumerate()
        .filter(|(index, _)| accepts(*index))
        .all(|(_, scan)| scan.error.is_some());
    for (index, scan) in scans.into_iter().enumerate() {
        let id = &ids[index];
        // Non-selected repositories can still affect links and package identity filtering.
        scan_diagnostics(&mut diagnostics, id, scan.error.as_deref(), scan.truncated);
        match request.section {
            Section::Overview => overview_rows(index, &scan, &ids, selected, &mut rows),
            Section::Dependencies if accepts(index) => dependency_rows(id, &scan, &mut rows),
            Section::Dependencies => {}
        }
    }
    if failed {
        return Err(shorten(&diagnostics.join("\n"), 3000).into_owned());
    }
    let mut heading = header.to_string();
    if let Some(index) = selected {
        heading.push_str(&format!("\nProject: {}", shorten(&ids[index], 400)));
    }
    if no_links {
        heading.push_str("\nFor file relationships in this checkout, use section=imports.");
    }
    if !diagnostics.is_empty() {
        heading.push_str("\nPartial scan: ");
        heading.push_str(&shorten(&diagnostics.join("\n"), 1000));
    }
    rows.retain(|row| query.is_empty() || row.to_lowercase().contains(&query));
    rows.sort();
    rows.dedup();
    Ok(page(&heading, rows, request.offset))
}

fn scan_diagnostics(rows: &mut Vec<String>, id: &str, error: Option<&str>, truncated: bool) {
    if let Some(error) = error {
        rows.push(format!("[{id}] Scan error: {error}"));
    }
    if truncated {
        rows.push(format!(
            "[{id}] Scan reached its file or evidence limit; some observations are unavailable."
        ));
    }
}

fn overview_rows(
    index: usize,
    scan: &RepoScan,
    ids: &[String],
    selected: Option<usize>,
    rows: &mut Vec<String>,
) {
    let id = &ids[index];
    let show_source = selected.is_none_or(|selected| selected == index);
    if show_source {
        rows.push(format!("{id} ({}) at {:?}", scan.target, scan.path));
    }
    for link in &scan.relationships {
        if (show_source || selected == Some(link.repo))
            && let Some(target) = ids.get(link.repo)
        {
            rows.push(format!("{id} -> {target} ({:?})", link.kind));
        }
    }
}

fn dependency_rows(id: &str, scan: &RepoScan, rows: &mut Vec<String>) {
    if scan.external_packages.is_empty() && scan.error.is_none() {
        rows.push(format!("{id}: no external registry dependencies observed"));
    }
    for package in &scan.external_packages {
        let kind = package.ecosystem;
        let name = &package.name;
        let spec = &package.spec;
        let version = package.version.as_deref();
        let exact = version.unwrap_or("exact version not found");
        let url =
            package_url(kind, name, version).map_or_else(String::new, |url| format!(" — {url}"));
        let aliases = if package.aliases.is_empty() {
            String::new()
        } else {
            format!(" (npm alias: {})", package.aliases.join(", "))
        };
        let basis = package
            .lockfile
            .as_deref()
            .unwrap_or_else(|| package.version_reason.unwrap_or("exact declaration"));
        rows.push(format!(
            "{id}: {kind:?} {name} {exact} (declared {spec:?}){aliases}{url} [{}:{}; {basis}]",
            package.manifest_path, package.declaration_key
        ));
    }
}

fn package_url(kind: Kind, name: &str, version: Option<&str>) -> Option<Url> {
    let base = match kind {
        Kind::Npm => "https://www.npmjs.com/package/",
        Kind::Cargo if version.is_some() => "https://docs.rs/",
        Kind::Cargo => "https://crates.io/crates/",
        Kind::Go => "https://pkg.go.dev/",
        Kind::Python => "https://pypi.org/project/",
        Kind::Submodule | Kind::Workspace => return None,
    };
    let mut url = Url::parse(base).ok()?;
    let mut path = url.path_segments_mut().ok()?;
    path.pop_if_empty();
    if kind == Kind::Go
        && let Some(version) = version
    {
        path.extend(format!("{name}@{version}").split('/'));
    } else {
        path.extend(name.split('/'));
        if let Some(version) = version {
            if kind == Kind::Npm {
                path.push("v");
            }
            path.push(version);
        }
    }
    drop(path);
    Some(url)
}

fn shorten(text: &str, limit: usize) -> std::borrow::Cow<'_, str> {
    const CLIPPED: &str = " [clipped]";
    if text.len() <= limit {
        return text.into();
    }
    let mut end = limit - CLIPPED.len();
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}{CLIPPED}", &text[..end]).into()
}

fn page(header: &str, rows: Vec<String>, offset: usize) -> Response {
    const MORE: &str = "\nMore observations available; use nextOffset with the same filters.";
    // The model transport also prints the continuation offset after the text.
    const CONTINUATION_BYTES: usize = "\nNext offset: ".len() + 20;
    let mut text = header.to_owned();
    let mut next_offset = None;
    if rows.len() <= offset {
        text.push_str(if offset == 0 {
            "\nNo matching observations."
        } else {
            "\nNo observations at this offset."
        });
    }
    for (index, row) in rows.iter().enumerate().skip(offset) {
        let row = shorten(row, ROW_LIMIT);
        if text.len() + 1 + row.len() + MORE.len() + CONTINUATION_BYTES > TEXT_LIMIT {
            if index > 100_000 || index == offset {
                text.push_str("\nPage limit reached. Narrow the query.");
            } else {
                text.push_str(MORE);
                next_offset = Some(index);
            }
            break;
        }
        text.push('\n');
        text.push_str(&row);
    }
    Response::Page { text, next_offset }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_checkout_does_not_accept_caller_paths() {
        let request = read_request(
            br#"{"cwd":"caller","stackManifest":"caller-manifest","trustDir":"caller-trust"}"#
                .as_slice(),
        )
        .unwrap();
        let paths = SessionPaths::resolve(&request, |name| match name {
            "ARMETIQ_GRAPH_CWD" => Some(PathBuf::from("host")),
            "ARMETIQ_GRAPH_TRUST_DIR" => Some(PathBuf::from("host-trust")),
            _ => None,
        })
        .unwrap();
        assert_eq!(paths.cwd, Path::new("host"));
        assert_eq!(paths.trust.as_deref(), Some(Path::new("host-trust")));
        assert!(paths.manifest.is_none());
    }

    #[test]
    fn dependency_query_finds_npm_install_alias_and_links_the_canonical_version() {
        let temp = tempfile::tempdir().unwrap();
        let init = crate::workspace::git(temp.path(), &["init", "-q"]).unwrap();
        assert!(init.status.success());
        std::fs::write(
            temp.path().join("package.json"),
            r#"{"dependencies":{"schema-lite":"npm:valibot@^1.0.0"}}"#,
        )
        .unwrap();
        std::fs::write(
            temp.path().join("package-lock.json"),
            r#"{"lockfileVersion":3,"packages":{"node_modules/schema-lite":{"name":"valibot","version":"1.1.0"}}}"#,
        )
        .unwrap();

        let request =
            read_request(br#"{"section":"dependencies","query":"schema-lite"}"#.as_slice())
                .unwrap();
        let Response::Page { text, .. } = run(request, |name| {
            (name == "ARMETIQ_GRAPH_CWD").then(|| temp.path().to_owned())
        })
        .unwrap() else {
            panic!("expected a dependency page");
        };
        assert!(
            text.contains(
                "Npm valibot 1.1.0 (declared \"npm:valibot@^1.0.0\") (npm alias: schema-lite) — https://www.npmjs.com/package/valibot/v/1.1.0"
            ),
            "{text}"
        );
    }

    #[test]
    fn rejects_invalid_filters_before_repository_access() {
        for input in [
            r#"{"offset":100001}"#,
            r#"{"project":" "}"#,
            r#"{"section":"trace"}"#,
        ] {
            assert!(read_request(input.as_bytes()).is_err());
        }
    }

    #[test]
    fn byte_bounded_pages_preserve_the_next_row() {
        let rows = vec!["💡".repeat(1_500), "second observation".repeat(160)];
        let Response::Page {
            text,
            next_offset: Some(offset),
        } = page("Observations:", rows.clone(), 0)
        else {
            panic!("expected a continuation");
        };
        assert!(text.len() <= 5_000);
        assert!(text.contains("[clipped]"));
        assert!(!text.contains("second observation"));
        let Response::Page {
            text,
            next_offset: None,
        } = page("Observations:", rows, offset)
        else {
            panic!("expected the last page");
        };
        assert!(text.contains("second observation"));
    }
}
