use super::{ExternalPackage, parse_node, workspace_matches};
use crate::code_graph::{
    ecosystems::{self, Ecosystem},
    npm_dependencies, registry_dependencies,
};
use glob::Pattern;
use std::collections::{BTreeMap, BTreeSet};

#[cfg(test)]
mod tests;

#[derive(Default)]
pub(super) struct Manifests {
    pub(super) node: BTreeMap<String, String>,
    pub(super) registry: BTreeMap<String, (Ecosystem, String)>,
}

pub(super) fn read<'a>(
    files: impl Iterator<Item = &'a str>,
    git: impl Fn(&[&str]) -> Option<String>,
) -> Manifests {
    let paths = files.filter(|path| {
        let name = basename(path);
        name == "package.json" || ecosystems::MANIFESTS.iter().any(|(file, _)| *file == name)
    });
    let mut manifests = Manifests::default();
    for (path, text) in read_texts(paths, &git) {
        if basename(&path) == "package.json" {
            manifests.node.insert(path, text);
        } else if let Some((_, ecosystem)) = ecosystems::MANIFESTS
            .iter()
            .find(|(name, _)| *name == basename(&path))
        {
            manifests.registry.insert(path, (*ecosystem, text));
        }
    }
    manifests
}

impl Manifests {
    pub(super) fn external_packages(
        &self,
        git: impl Fn(&[&str]) -> Option<String>,
    ) -> Vec<ExternalPackage> {
        let cargo = self
            .registry
            .iter()
            .filter_map(|(path, (ecosystem, text))| {
                (*ecosystem == Ecosystem::Cargo).then_some(())?;
                Some((path.as_str(), toml::from_str::<toml::Table>(text).ok()?))
            })
            .collect::<BTreeMap<_, _>>();
        let cargo_packages = cargo
            .iter()
            .filter(|(_, manifest)| registry_dependencies::has_cargo_declarations(manifest))
            .map(|(path, manifest)| {
                let workspace = cargo_workspace(path, manifest, &cargo);
                let lock = join(workspace.unwrap_or_else(|| directory(path)), "Cargo.lock");
                (path, manifest, workspace, lock)
            })
            .collect::<Vec<_>>();
        let nodes = self
            .node
            .iter()
            .filter_map(|(path, text)| Some((path.as_str(), parse_node(text)?)))
            .collect::<BTreeMap<_, _>>();
        let node_packages = nodes
            .iter()
            .filter(|(_, node)| node.dependency_names().next().is_some())
            .map(|(&path, _)| {
                let dir = directory(path);
                let workspace = ancestors(dir).find(|ancestor| {
                    nodes
                        .get(join(ancestor, "package.json").as_str())
                        .is_some_and(|root| {
                            let importer = relative(ancestor, dir);
                            workspace_matches(
                                &root.workspace_patterns().collect::<Vec<_>>(),
                                importer,
                            )
                        })
                });
                (path, dir, workspace)
            })
            .collect::<Vec<_>>();

        let mut preferred = cargo_packages
            .iter()
            .map(|(_, _, _, lock)| lock.clone())
            .collect::<BTreeSet<_>>();
        preferred.extend(
            node_packages
                .iter()
                .map(|(_, dir, workspace)| join(workspace.unwrap_or(dir), "npm-shrinkwrap.json")),
        );
        let mut locks = read_texts(preferred.iter().map(String::as_str), &git);
        let npm_fallbacks = node_packages
            .iter()
            .map(|(_, dir, workspace)| workspace.unwrap_or(dir))
            .filter(|dir| !locks.contains_key(&join(dir, "npm-shrinkwrap.json")))
            .map(|dir| join(dir, "package-lock.json"))
            .collect::<BTreeSet<_>>();
        locks.extend(read_texts(npm_fallbacks.iter().map(String::as_str), &git));

        let mut packages = Vec::new();
        for (path, dir, workspace) in node_packages {
            let owner = workspace.unwrap_or(dir);
            let lock = ["npm-shrinkwrap.json", "package-lock.json"]
                .into_iter()
                .find_map(|name| {
                    locks
                        .get_key_value(&join(owner, name))
                        .map(|(path, text)| (path.as_str(), text.as_str()))
                });
            packages.extend(npm_dependencies::parse(
                path,
                &self.node[path],
                lock,
                relative(owner, dir),
            ));
        }
        for (path, manifest, workspace, lock) in cargo_packages {
            let workspace = workspace.and_then(|dir| cargo.get(join(dir, "Cargo.toml").as_str()));
            let lock = locks.get(&lock).map(|text| (lock.as_str(), text.as_str()));
            packages.extend(registry_dependencies::cargo(
                path, manifest, workspace, lock,
            ));
        }
        for (path, (ecosystem, text)) in &self.registry {
            if *ecosystem != Ecosystem::Cargo {
                packages.extend(registry_dependencies::parse(*ecosystem, path, text));
            }
        }
        packages.sort_by(|left, right| {
            (
                &left.name,
                left.ecosystem,
                &left.manifest_path,
                &left.declaration_key,
                &left.spec,
            )
                .cmp(&(
                    &right.name,
                    right.ecosystem,
                    &right.manifest_path,
                    &right.declaration_key,
                    &right.spec,
                ))
        });
        packages
    }
}

fn cargo_workspace<'a>(
    path: &'a str,
    manifest: &toml::Table,
    all: &'a BTreeMap<&str, toml::Table>,
) -> Option<&'a str> {
    if manifest.contains_key("workspace") {
        return None;
    }
    let dir = directory(path);
    if let Some(configured) = manifest
        .get("package")
        .and_then(|package| package.get("workspace"))
    {
        let root = normalize_relative(dir, configured.as_str()?)?;
        let (root_path, owner) = all.get_key_value(join(&root, "Cargo.toml").as_str())?;
        let workspace = owner.get("workspace")?;
        let member = if root.is_empty() {
            dir
        } else {
            dir.strip_prefix(&root)?.strip_prefix('/')?
        };
        return (!cargo_pattern_matches(workspace.get("exclude"), member))
            .then_some(directory(root_path));
    }
    let (ancestor, workspace) = ancestors(dir).find_map(|ancestor| {
        let workspace = all
            .get(join(ancestor, "Cargo.toml").as_str())?
            .get("workspace")?;
        Some((ancestor, workspace))
    })?;
    let member = relative(ancestor, dir);
    (cargo_pattern_matches(workspace.get("members"), member)
        && !cargo_pattern_matches(workspace.get("exclude"), member))
    .then_some(ancestor)
}

fn cargo_pattern_matches(patterns: Option<&toml::Value>, path: &str) -> bool {
    patterns
        .and_then(toml::Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(toml::Value::as_str)
        .any(|pattern| {
            Pattern::new(pattern.trim_start_matches("./").trim_end_matches('/'))
                .is_ok_and(|pattern| workspace_matches(&[(true, pattern)], path))
        })
}

fn normalize_relative(dir: &str, path: &str) -> Option<String> {
    if path.starts_with('/') || path.contains(['\\', ':', '\0']) {
        return None;
    }
    let mut parts = dir
        .split('/')
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            other => parts.push(other),
        }
    }
    Some(parts.join("/"))
}

fn basename(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

fn directory(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(dir, _)| dir)
}

fn ancestors(dir: &str) -> impl Iterator<Item = &str> {
    std::iter::successors((!dir.is_empty()).then(|| directory(dir)), |dir| {
        (!dir.is_empty()).then(|| directory(dir))
    })
}

fn relative<'a>(ancestor: &str, dir: &'a str) -> &'a str {
    if dir == ancestor {
        ""
    } else {
        dir.strip_prefix(ancestor)
            .unwrap_or(dir)
            .trim_start_matches('/')
    }
}

fn join(dir: &str, file: &str) -> String {
    if dir.is_empty() {
        file.to_owned()
    } else {
        format!("{dir}/{file}")
    }
}

pub(super) fn read_texts<'a>(
    paths: impl Iterator<Item = &'a str>,
    git: &impl Fn(&[&str]) -> Option<String>,
) -> BTreeMap<String, String> {
    // Runner limits argv count; bound Windows/SSH command length as well.
    let mut batch = Vec::new();
    let mut bytes = 0;
    let mut texts = BTreeMap::new();
    for path in paths {
        let pathspec = format!(":(top,literal){path}");
        if !batch.is_empty() && (batch.len() == 64 || bytes + pathspec.len() > 6000) {
            read_batch(&batch, git, &mut texts);
            batch.clear();
            bytes = 0;
        }
        bytes += pathspec.len() + 1;
        batch.push(pathspec);
    }
    if !batch.is_empty() {
        read_batch(&batch, git, &mut texts);
    }
    texts
}

fn read_batch(
    pathspecs: &[String],
    git: &impl Fn(&[&str]) -> Option<String>,
    texts: &mut BTreeMap<String, String>,
) {
    let args = [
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
    .collect::<Vec<_>>();
    let Some(output) = git(&args) else { return };
    let mut remaining = output.as_str();
    while let Some((file, payload)) = remaining.split_once('\0') {
        let (line, rest) = payload.split_once('\n').unwrap_or((payload, ""));
        let text = texts.entry(file.to_owned()).or_default();
        text.push_str(line.trim_end_matches('\r'));
        text.push('\n');
        remaining = rest;
    }
}
