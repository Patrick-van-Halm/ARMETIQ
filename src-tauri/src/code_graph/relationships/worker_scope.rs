use super::{Kind, checkout_links, git_text, read_manifests, relative_checkout, workspace_matches};
use crate::{
    api_map,
    code_graph::{RepoScan, ScanMode, scan_repos},
    stack_target::Runner,
};
use serde::Serialize;
use std::{collections::BTreeMap, path::Path};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NestedMember {
    path: String,
    member: usize,
    gitlink: bool,
}

pub(crate) fn nested_members(
    repos: Vec<api_map::Repo>,
    source: usize,
    trust: &Path,
) -> Result<Vec<NestedMember>, String> {
    let target = repos[source].1.clone();
    let scans = scan_repos(repos, trust, ScanMode::Connections)?;
    let parent = &scans[source];
    if let Some(error) = &parent.error {
        return Err(error.clone());
    }
    let runner = Runner {
        target: &target,
        trust_dir: trust,
    };
    let git = |args: &[&str]| git_text(&runner, &parent.path, args);
    let mut owners = BTreeMap::new();
    let patterns: Vec<_> = parent.metadata.workspace_patterns().collect();
    if !patterns.is_empty() {
        let files = git(&[
            "ls-files",
            "-z",
            "--cached",
            "--others",
            "--exclude-standard",
            "--",
            ":(glob)**/package.json",
        ])
        .ok_or("Could not list stack workspace packages.")?;
        let specs: Vec<_> = files
            .split_terminator('\0')
            .filter(|file| {
                file.strip_suffix("/package.json")
                    .is_some_and(|path| workspace_matches(&patterns, path))
            })
            .map(|file| format!(":(top,literal){file}"))
            .collect();
        for (file, contents) in read_manifests(git, &specs) {
            let Some(name) =
                serde_json::from_str::<super::NodePackage>(contents.trim_start_matches('\u{feff}'))
                    .ok()
                    .and_then(|package| package.name)
            else {
                continue;
            };
            let mut matching = scans.iter().enumerate().filter(|(index, scan)| {
                *index != source && package_name(scan) == Some(name.as_str())
            });
            if let Some((index, _)) = matching.next().filter(|_| matching.next().is_none())
                && let Some(path) = file.strip_suffix("/package.json")
            {
                owners.insert(path.to_owned(), (index, false));
            }
        }
    }
    checkout_links(&scans, source, |member, kind, path| {
        if kind == Kind::Submodule {
            owners.insert(path.to_owned(), (member, true));
        }
    });
    for (index, scan) in scans
        .iter()
        .enumerate()
        .filter(|(index, _)| *index != source)
    {
        if let Some(path) = relative_checkout(parent, scan) {
            owners
                .entry(path)
                .and_modify(|owner| owner.0 = index)
                .or_insert((index, false));
        }
    }
    let specs: Vec<_> = owners
        .iter()
        .filter(|&(_, &(_, declared))| declared)
        .map(|(path, _)| format!(":(top,literal){path}"))
        .collect();
    let mut gitlinks = std::collections::HashSet::new();
    if !specs.is_empty() {
        let args: Vec<_> = ["ls-files", "--stage", "-z", "--"]
            .into_iter()
            .chain(specs.iter().map(String::as_str))
            .collect();
        let index = git(&args).ok_or("Could not inspect stack submodule pointers.")?;
        gitlinks.extend(index.split_terminator('\0').filter_map(|line| {
            let (entry, path) = line.split_once('\t')?;
            entry.starts_with("160000 ").then(|| path.to_owned())
        }));
    }
    Ok(owners
        .into_iter()
        .map(|(path, (member, _))| NestedMember {
            gitlink: gitlinks.contains(&path),
            path,
            member,
        })
        .collect())
}

fn package_name(scan: &RepoScan) -> Option<&str> {
    scan.metadata.package.as_ref()?.name.as_deref()
}
