use super::{
    RepoScan, ScanMode,
    ecosystems::{self, Ecosystem},
    npm_dependencies, registry_dependencies,
};
use crate::{
    stack_git::GitTarget,
    stack_target::{Runner, Target},
};
use glob::{MatchOptions, Pattern};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};

mod worker_scope;

pub(crate) use worker_scope::nested_members;

#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd, Serialize)]
pub(super) enum Kind {
    Submodule,
    Workspace,
    Npm,
    Cargo,
    Go,
    Python,
}

impl From<Ecosystem> for Kind {
    fn from(value: Ecosystem) -> Self {
        match value {
            Ecosystem::Cargo => Self::Cargo,
            Ecosystem::Go => Self::Go,
            Ecosystem::Python => Self::Python,
        }
    }
}

#[derive(Serialize)]
pub(super) struct Relationship {
    pub(super) repo: usize,
    pub(super) kind: Kind,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub(super) struct ExternalPackage {
    pub(super) ecosystem: Kind,
    pub(super) name: String,
    pub(super) version: Option<String>,
    pub(super) spec: String,
    #[serde(skip)]
    pub(super) aliases: Vec<String>,
}

fn external_packages(
    manifests: &BTreeMap<String, String>,
    git: impl Fn(&[&str]) -> Option<String>,
) -> Vec<ExternalPackage> {
    let read_lock = |pathspec| {
        git(&[
            "grep",
            "--untracked",
            "--no-color",
            "--no-textconv",
            "--no-line-number",
            "-h",
            "-I",
            "-e",
            "^",
            "--",
            pathspec,
        ])
    };
    let mut packages = Vec::new();
    if let Some(text) = manifests.get("package.json") {
        let lockfile = read_lock(":(top,literal)npm-shrinkwrap.json")
            .or_else(|| read_lock(":(top,literal)package-lock.json"));
        packages.extend(npm_dependencies::parse(text, lockfile.as_deref()));
    }
    for (name, ecosystem) in ecosystems::MANIFESTS {
        if let Some(text) = manifests.get(*name) {
            let lockfile = match ecosystem {
                Ecosystem::Cargo => read_lock(":(top,literal)Cargo.lock"),
                Ecosystem::Go | Ecosystem::Python => None,
            };
            packages.extend(
                registry_dependencies::parse(*ecosystem, text, lockfile.as_deref())
                    .into_iter()
                    .map(|(name, version, spec)| ExternalPackage {
                        ecosystem: (*ecosystem).into(),
                        name,
                        version,
                        spec,
                        aliases: Vec::new(),
                    }),
            );
        }
    }
    packages.sort_by(|left, right| {
        (&left.name, left.ecosystem, &left.version, &left.spec).cmp(&(
            &right.name,
            right.ecosystem,
            &right.version,
            &right.spec,
        ))
    });
    packages.dedup_by(|left, right| {
        left.name == right.name
            && left.ecosystem == right.ecosystem
            && left.version == right.version
            && left.spec == right.spec
    });
    packages
}

#[derive(Default)]
struct Submodule {
    path: String,
    url: String,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Workspaces {
    Paths(Vec<String>),
    Object { packages: Vec<String> },
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct NodePackage {
    name: Option<String>,
    workspaces: Option<Workspaces>,
    dependencies: BTreeMap<String, String>,
    dev_dependencies: BTreeMap<String, String>,
    optional_dependencies: BTreeMap<String, String>,
    peer_dependencies: BTreeMap<String, String>,
}

impl NodePackage {
    fn dependency_names(&self) -> impl Iterator<Item = &str> {
        [
            &self.dependencies,
            &self.dev_dependencies,
            &self.optional_dependencies,
            &self.peer_dependencies,
        ]
        .into_iter()
        .flat_map(|group| group.iter())
        .map(|(name, specifier)| {
            specifier
                .strip_prefix("npm:")
                .and_then(|alias| {
                    let end = alias
                        .get(1..)?
                        .find('@')
                        .map_or(alias.len(), |index| index + 1);
                    alias.get(..end).filter(|target| !target.is_empty())
                })
                .unwrap_or(name)
        })
    }
}

#[derive(Default)]
pub(super) struct Metadata {
    origin: Option<Url>,
    submodules: Vec<Submodule>,
    package: Option<NodePackage>,
    packages: Vec<(Kind, ecosystems::Package)>,
    windows: bool,
}

impl Metadata {
    pub(super) fn read(
        runner: &Runner<'_>,
        root: &str,
        files: &[String],
        stack: bool,
        mode: ScanMode,
    ) -> (Self, Vec<ExternalPackage>) {
        let git = |args: &[&str]| git_text(runner, root, args);
        let has = |path| files.iter().any(|file| file == path);
        let origin = stack
            .then(|| git(&["config", "--null", "--get", "remote.origin.url"]))
            .flatten()
            .and_then(|value| remote_url(value.trim_end_matches('\0')));
        let submodules = if stack && has(".gitmodules") {
            git(&[
                "config",
                "--no-includes",
                "--file",
                ".gitmodules",
                "--null",
                "--get-regexp",
                r"^submodule\..*\.(path|url)$",
            ])
            .map_or_else(Vec::new, |value| parse_submodules(&value))
        } else {
            Vec::new()
        };
        let manifest_names = std::iter::once("package.json")
            .chain(ecosystems::MANIFESTS.iter().map(|(name, _)| *name));
        let pathspecs: Vec<_> = manifest_names
            .filter(|name| has(name))
            .map(|name| format!(":(top,literal){name}"))
            .collect();
        let manifests = read_manifests(git, &pathspecs);
        let package = manifests
            .get("package.json")
            .and_then(|text| serde_json::from_str(text.trim_start_matches('\u{feff}')).ok());
        let packages = ecosystems::MANIFESTS
            .iter()
            .filter_map(|(name, ecosystem)| {
                let package = ecosystems::parse(*ecosystem, manifests.get(*name)?)?;
                Some(((*ecosystem).into(), package))
            })
            .collect();
        (
            Self {
                origin,
                submodules,
                package,
                packages,
                windows: cfg!(windows) && matches!(runner.target, Target::Local),
            },
            // Edges use manifest identities, not external registry versions or lockfiles.
            match mode {
                ScanMode::Connections => Vec::new(),
                ScanMode::Dependencies | ScanMode::Full => external_packages(&manifests, git),
            },
        )
    }

    fn package_names(&self) -> impl Iterator<Item = (Kind, &str)> {
        self.package
            .iter()
            .filter_map(|package| Some((Kind::Npm, package.name.as_deref()?)))
            .chain(
                self.packages
                    .iter()
                    .filter_map(|(kind, package)| Some((*kind, package.name.as_deref()?))),
            )
    }

    fn dependencies(&self) -> impl Iterator<Item = (Kind, &str)> {
        self.package
            .iter()
            .flat_map(|package| package.dependency_names().map(|name| (Kind::Npm, name)))
            .chain(self.packages.iter().flat_map(|(kind, package)| {
                package
                    .dependencies
                    .iter()
                    .map(|name| (*kind, name.as_str()))
            }))
    }

    fn workspace_patterns(&self) -> impl Iterator<Item = (bool, Pattern)> {
        let paths = match self.package.as_ref().and_then(|p| p.workspaces.as_ref()) {
            Some(Workspaces::Paths(paths) | Workspaces::Object { packages: paths }) => {
                paths.as_slice()
            }
            None => &[],
        };
        paths.iter().filter_map(|path| {
            let (include, path) = path
                .strip_prefix('!')
                .map_or((true, path.as_str()), |p| (false, p));
            let path = path.trim_start_matches("./").trim_end_matches('/');
            Pattern::new(path).ok().map(|pattern| (include, pattern))
        })
    }
}

fn git_text(runner: &Runner<'_>, root: &str, args: &[&str]) -> Option<String> {
    let output = runner.git(root, args).ok()?;
    if !output.status.success() {
        return None;
    }
    String::from_utf8(output.stdout).ok()
}

fn read_manifests(
    git: impl Fn(&[&str]) -> Option<String>,
    pathspecs: &[String],
) -> BTreeMap<String, String> {
    let package_files = if pathspecs.is_empty() {
        None
    } else {
        let args: Vec<_> = [
            "grep",
            "--untracked",
            "--no-color",
            "--no-textconv",
            "--no-line-number",
            "-H",
            "-z",
            "-I",
            "-e",
            "^",
            "--",
        ]
        .into_iter()
        .chain(pathspecs.iter().map(String::as_str))
        .collect();
        git(&args)
    };
    let mut manifests = BTreeMap::<String, String>::new();
    for (file, line) in package_files
        .as_deref()
        .unwrap_or_default()
        .lines()
        .filter_map(|row| row.split_once('\0'))
    {
        let content = manifests.entry(file.to_owned()).or_default();
        content.push_str(line);
        content.push('\n');
    }
    manifests
}

fn parse_submodules(config: &str) -> Vec<Submodule> {
    let mut entries = BTreeMap::<_, Submodule>::new();
    for (key, value) in config.split('\0').filter_map(|row| row.split_once('\n')) {
        let Some((name, field)) = key.rsplit_once('.') else {
            continue;
        };
        let entry = entries.entry(name).or_default();
        match field {
            "path" => entry.path = value.to_owned(),
            "url" => entry.url = value.to_owned(),
            _ => {}
        }
    }
    entries
        .into_values()
        .filter(|entry| !entry.path.is_empty())
        .collect()
}

fn remote_url(value: &str) -> Option<Url> {
    let url = if value.contains("://") {
        Url::parse(value).ok()?
    } else {
        let (host, path) = value.split_once(':')?;
        if host.contains(['/', '\\']) || host.len() == 1 {
            return None;
        }
        Url::parse(&format!("ssh://{host}/{}", path.trim_start_matches('/'))).ok()?
    };
    matches!(url.scheme(), "https" | "http" | "ssh" | "git").then_some(url)
}

fn submodule_url(value: &str, origin: Option<&Url>) -> Option<Url> {
    if value.starts_with("./") || value.starts_with("../") {
        let mut base = origin?.clone();
        base.set_query(None);
        base.set_fragment(None);
        base.set_path(&format!("{}/", base.path().trim_end_matches('/')));
        base.join(value).ok()
    } else {
        remote_url(value)
    }
}

fn same_remote(left: &Url, right: &Url) -> bool {
    left.host_str()
        .zip(right.host_str())
        .is_some_and(|(left, right)| left.eq_ignore_ascii_case(right))
        && left.port() == right.port()
        && repo_path(left) == repo_path(right)
}

fn repo_path(url: &Url) -> &str {
    let path = url.path().trim_end_matches('/');
    path.strip_suffix(".git").unwrap_or(path)
}

fn add(links: &mut Vec<Relationship>, repo: usize, kind: Kind) {
    if !links
        .iter()
        .any(|link| link.repo == repo && link.kind == kind)
    {
        links.push(Relationship { repo, kind });
    }
}

fn relative_checkout(parent: &RepoScan, child: &RepoScan) -> Option<String> {
    if parent.target != child.target {
        return None;
    }
    let normalize = |value: &str| {
        if parent.metadata.windows {
            value.replace('\\', "/").to_ascii_lowercase()
        } else {
            value.to_owned()
        }
    };
    let prefix = format!("{}/", normalize(&parent.path).trim_end_matches('/'));
    let path = normalize(&child.path);
    let relative = path.strip_prefix(&prefix)?;
    (!relative.is_empty()).then(|| {
        // Keep the original casing in the prompt and Git pathspecs.
        child.path[child.path.len() - relative.len()..]
            .replace(if parent.metadata.windows { '\\' } else { '/' }, "/")
    })
}

fn workspace_matches(patterns: &[(bool, Pattern)], relative: &str) -> bool {
    patterns.iter().fold(false, |matched, (include, pattern)| {
        if pattern.matches_with(
            relative,
            MatchOptions {
                require_literal_separator: true,
                require_literal_leading_dot: true,
                ..MatchOptions::new()
            },
        ) {
            *include
        } else {
            matched
        }
    })
}

fn checkout_links(scans: &[RepoScan], source: usize, mut emit: impl FnMut(usize, Kind, &str)) {
    let parent = &scans[source];
    let candidates: Vec<_> = scans
        .iter()
        .enumerate()
        .filter(|(index, scan)| *index != source && !scan.files.is_empty())
        .map(|(index, scan)| (index, scan, relative_checkout(parent, scan)))
        .collect();
    let patterns: Vec<_> = parent.metadata.workspace_patterns().collect();
    for (index, scan, relative) in &candidates {
        if let Some(path) = relative
            .as_deref()
            .filter(|path| workspace_matches(&patterns, path))
            && scan.metadata.package.is_some()
        {
            emit(*index, Kind::Workspace, path);
        }
    }
    for module in &parent.metadata.submodules {
        let module_path = module.path.trim_start_matches("./").trim_end_matches('/');
        if module_path
            .split('/')
            .any(|part| matches!(part, "" | "." | ".."))
        {
            continue;
        }
        let exact = candidates
            .iter()
            .find(|(_, _, relative)| relative.as_deref() == Some(module_path));
        let matched = exact.or_else(|| {
            let url = submodule_url(&module.url, parent.metadata.origin.as_ref())?;
            let mut matching = candidates.iter().filter(|(_, scan, _)| {
                scan.metadata
                    .origin
                    .as_ref()
                    .is_some_and(|origin| same_remote(&url, origin))
            });
            let only = matching.next()?;
            matching.next().is_none().then_some(only)
        });
        if let Some((index, scan, _)) = matched {
            emit(*index, Kind::Submodule, module_path);
            if scan.metadata.package.is_some() && workspace_matches(&patterns, module_path) {
                emit(*index, Kind::Workspace, module_path);
            }
        }
    }
}

fn links_for(scans: &[RepoScan], source: usize) -> Vec<Relationship> {
    let mut links = Vec::new();
    checkout_links(scans, source, |repo, kind, _| add(&mut links, repo, kind));
    links
}

pub(super) fn connect(scans: &mut [RepoScan]) {
    let mut packages = HashMap::<Kind, HashMap<String, Option<usize>>>::new();
    for (index, scan) in scans.iter().enumerate() {
        for (kind, name) in scan.metadata.package_names() {
            packages
                .entry(kind)
                .or_default()
                .entry(name.to_owned())
                .and_modify(|repo| *repo = None)
                .or_insert(Some(index));
        }
    }
    let links: Vec<_> = scans
        .iter()
        .enumerate()
        .map(|(index, scan)| {
            let mut links = links_for(scans, index);
            for (kind, dependency) in scan.metadata.dependencies() {
                if let Some(Some(repo)) =
                    packages.get(&kind).and_then(|names| names.get(dependency))
                    && *repo != index
                {
                    add(&mut links, *repo, kind);
                }
            }
            links.sort_by_key(|link| (link.repo, link.kind));
            links
        })
        .collect();
    for (scan, links) in scans.iter_mut().zip(links) {
        scan.relationships = links;
        scan.external_packages.retain(|package| {
            !packages
                .get(&package.ecosystem)
                .is_some_and(|names| names.contains_key(&package.name))
        });
    }
}
