use std::{collections::BTreeSet, fs, path::Path};

use serde::Serialize;

use super::{PREVIEW_LIMIT, is_binary, read_prefix, resolve};
use crate::{stack_target::Target, workspace::Workspace};

const RESULTS: usize = 100;
const WALK_LIMIT: usize = 12_000;
const SEARCH_BYTES: u64 = 24 * 1024 * 1024;

#[derive(Serialize)]
pub struct Hit {
    path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    line: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    preview: Option<String>,
}

#[derive(Default, Serialize)]
pub struct Search {
    hits: Vec<Hit>,
    limited: bool,
    omitted: Vec<String>,
}

pub(super) fn search(
    workspace: &Workspace,
    member: Option<&str>,
    query: &str,
    contents: bool,
) -> Result<Search, String> {
    let query = query.trim();
    if query.is_empty() || query.len() > 200 || query.contains(['\n', '\r', '\0']) {
        return Err("Enter a search term between 1 and 200 bytes on one line.".into());
    }
    let mut result = Search::default();
    let mut names = Vec::new();
    if workspace.stack_name.is_none() {
        search_root(
            &workspace.root,
            "",
            query,
            contents,
            &mut result,
            &mut names,
        )?;
    } else if let Some(label) = member {
        let (root, _) = super::stack_member(workspace, label)?
            .ok_or("This project is no longer in the stack.")?;
        search_root(
            &root,
            &format!("{label}/"),
            query,
            contents,
            &mut result,
            &mut names,
        )?;
    } else {
        for (label, target, root) in crate::stack::file_repos(workspace)? {
            if !matches!(target, Target::Local) {
                result.omitted.push(label);
                continue;
            }
            search_root(
                Path::new(&root),
                &format!("{label}/"),
                query,
                contents,
                &mut result,
                &mut names,
            )?;
        }
    }
    if !contents {
        names.sort_unstable();
        result.limited |= names.len() > RESULTS;
        result.hits = names
            .into_iter()
            .take(RESULTS)
            .map(|(_, path)| Hit {
                path,
                line: None,
                preview: None,
            })
            .collect();
    }
    Ok(result)
}

fn search_root(
    root: &Path,
    prefix: &str,
    query: &str,
    contents: bool,
    result: &mut Search,
    names: &mut Vec<(u8, String)>,
) -> Result<(), String> {
    if contents && result.hits.len() >= RESULTS {
        result.limited = true;
        return Ok(());
    }
    let listing = crate::workspace::git(
        root,
        &[
            "ls-files",
            "-z",
            "--cached",
            "--others",
            "--exclude-standard",
            "--",
            ".",
        ],
    );
    let remote = crate::remote_server::ssh_location(root).is_some();
    let paths = match listing {
        Ok(out) if out.status.success() => out
            .stdout
            .split(|&byte| byte == 0)
            .filter_map(|path| std::str::from_utf8(path).ok())
            .filter(|path| !path.is_empty() && !path.chars().any(char::is_control))
            .map(str::to_owned)
            .collect::<BTreeSet<_>>(),
        _ if !remote => walk(root, &mut result.limited)?,
        _ => return Err("Could not list files in this SSH repository.".into()),
    };
    if contents && remote {
        return remote_contents(root, prefix, query, result);
    }
    let query = if contents {
        query.to_owned()
    } else {
        query.replace('\\', "/")
    }
    .to_lowercase();
    let mut bytes_left = SEARCH_BYTES;
    for path in paths {
        let full = format!("{prefix}{path}");
        if contents {
            if bytes_left == 0 || result.hits.len() >= RESULTS {
                result.limited = true;
                break;
            }
            let Ok((bytes, size)) = read_prefix(root, &path, PREVIEW_LIMIT.min(bytes_left)) else {
                continue;
            };
            bytes_left = bytes_left.saturating_sub(bytes.len() as u64);
            if size > bytes.len() as u64 {
                result.limited = true;
                continue;
            }
            if is_binary(&bytes) {
                continue;
            }
            let Ok(text) = std::str::from_utf8(&bytes) else {
                continue;
            };
            for (index, line) in text.lines().enumerate() {
                if line.to_lowercase().contains(&query) {
                    if result.hits.len() == RESULTS {
                        result.limited = true;
                        break;
                    }
                    result.hits.push(Hit {
                        path: full.clone(),
                        line: Some(index + 1),
                        preview: Some(snippet(line, &query)),
                    });
                }
            }
        } else if let Some(rank) = rank(&full, &query)
            && (remote || resolve(root, &path).is_ok_and(|path| path.is_file()))
        {
            names.push((rank, full));
        }
    }
    Ok(())
}

fn snippet(line: &str, query: &str) -> String {
    // Limit both the allocation and UI width, keeping the match in view when possible.
    let offset = line.to_lowercase().find(query).unwrap_or_default();
    let start = line
        .char_indices()
        .map(|(index, _)| index)
        .take_while(|index| *index <= offset.saturating_sub(40))
        .last()
        .unwrap_or_default();
    line[start..].trim().chars().take(240).collect()
}

fn rank(path: &str, query: &str) -> Option<u8> {
    let path = path.to_lowercase();
    let name = path.rsplit('/').next().unwrap_or(&path);
    if name == query {
        return Some(0);
    }
    if name.starts_with(query) {
        return Some(1);
    }
    if path.contains(query) {
        return Some(2);
    }
    let mut candidate = path.chars();
    query
        .chars()
        .all(|wanted| candidate.by_ref().any(|ch| ch == wanted))
        .then_some(3)
}

fn walk(root: &Path, limited: &mut bool) -> Result<BTreeSet<String>, String> {
    let root = root.canonicalize().map_err(|error| error.to_string())?;
    let mut pending = vec![root.clone()];
    let mut paths = BTreeSet::new();
    let mut seen = 0;
    while let Some(dir) = pending.pop() {
        let Ok(entries) = fs::read_dir(dir) else {
            continue;
        };
        for entry in entries.flatten() {
            seen += 1;
            if seen > WALK_LIMIT {
                *limited = true;
                return Ok(paths);
            }
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                if !matches!(
                    entry.file_name().to_str(),
                    Some(".git" | "node_modules" | "target" | ".venv")
                ) {
                    let path = entry.path();
                    if path.canonicalize().is_ok_and(|real| real == path) {
                        pending.push(path);
                    }
                }
            } else if kind.is_file() && entry.file_name() != ".git" {
                let path = entry.path();
                if let Some(path) = path.strip_prefix(&root).ok().and_then(Path::to_str) {
                    paths.insert(path.replace(std::path::MAIN_SEPARATOR, "/"));
                }
            }
        }
    }
    Ok(paths)
}

fn remote_contents(
    root: &Path,
    prefix: &str,
    query: &str,
    result: &mut Search,
) -> Result<(), String> {
    let output = crate::workspace::git(
        root,
        &[
            "grep",
            "--untracked",
            "-n",
            "-z",
            "-I",
            "-i",
            "-F",
            "-e",
            query,
            "--",
            ".",
        ],
    )?;
    if !output.status.success() && output.status.code() != Some(1) {
        return Err("Could not search text in this SSH repository.".into());
    }
    let mut bytes = output.stdout.as_slice();
    let query = query.to_lowercase();
    fn field(bytes: &[u8], separator: u8) -> Option<(&[u8], &[u8])> {
        let index = bytes.iter().position(|byte| *byte == separator)?;
        Some((&bytes[..index], &bytes[index + 1..]))
    }
    while let Some((path, tail)) = field(bytes, 0) {
        let Some((line, tail)) = field(tail, 0) else {
            break;
        };
        let Some((text, tail)) = field(tail, b'\n') else {
            break;
        };
        bytes = tail;
        if result.hits.len() == RESULTS {
            result.limited = true;
            break;
        }
        let Ok(path) = std::str::from_utf8(path) else {
            continue;
        };
        let Ok(line) = String::from_utf8_lossy(line).parse() else {
            continue;
        };
        result.hits.push(Hit {
            path: format!("{prefix}{path}"),
            line: Some(line),
            preview: Some(snippet(&String::from_utf8_lossy(text), &query)),
        });
    }
    Ok(())
}
