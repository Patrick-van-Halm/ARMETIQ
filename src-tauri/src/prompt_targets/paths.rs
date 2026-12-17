use crate::workspace;
use serde::Serialize;

#[derive(Default, Serialize)]
pub struct WorkspacePathMatches {
    pub(super) paths: Vec<String>,
    unavailable: Vec<String>,
}

pub(super) fn find_stack_paths(
    main_root: &std::path::Path,
    members: Vec<(String, crate::stack_target::Target, String)>,
    query: &str,
) -> WorkspacePathMatches {
    use crate::stack_target::Target;

    let mut result = WorkspacePathMatches::default();
    if query.len() > 1024 {
        return result;
    }
    let query = query.replace('\\', "/");
    let query_lower = query.to_lowercase();
    let scope = query.split_once('/').and_then(|(prefix, rest)| {
        let exact = members.iter().position(|(label, _, _)| label == prefix);
        let prefix = prefix.to_lowercase();
        let mut folded = members
            .iter()
            .enumerate()
            .filter(|(_, (label, _, _))| label.to_lowercase() == prefix);
        exact
            .or_else(|| {
                let (index, _) = folded.next()?;
                folded.next().is_none().then_some(index)
            })
            .map(|index| (index, rest))
    });
    let mut matches = Vec::new();
    if scope.is_none() {
        match crate::file_explorer::shared_stack_paths(main_root, &members, &query_lower) {
            Ok(paths) => matches = paths,
            Err(_) => result.unavailable.push("shared stack files".into()),
        }
    }
    let mut running = None;
    for (index, (label, target, path)) in members.into_iter().enumerate() {
        let label_lower = label.to_lowercase();
        let member_query = if let Some((scoped, rest)) = scope {
            if index != scoped {
                continue;
            }
            rest
        } else {
            if label_lower.contains(&query_lower) {
                let rank = u8::from(!label_lower.starts_with(&query_lower));
                matches.push((rank, format!("{label}/")));
            }
            // Plain @ searches include active WSL checkouts without waking a distro or connecting to SSH.
            match &target {
                Target::Local => {}
                Target::Wsl { distro } => {
                    let names = running.get_or_insert_with(crate::remote_folders::running_distros);
                    if !names.iter().any(|name| name.eq_ignore_ascii_case(distro)) {
                        continue;
                    }
                }
                Target::Ssh { .. } => continue,
            }
            if label_lower.starts_with(&query_lower) {
                ""
            } else {
                &query
            }
        };
        let root = match target {
            Target::Local => Ok(std::path::PathBuf::from(path)),
            Target::Wsl { distro } => Ok(std::path::PathBuf::from(format!(
                r"\\wsl.localhost\{distro}{}",
                path.replace('/', "\\")
            ))),
            target @ Target::Ssh { .. } => crate::remote_server::ssh_member_root(target, &path),
        };
        match root.and_then(|root| workspace::find_paths(&root, member_query)) {
            Ok(paths) => {
                for path in paths {
                    let full = format!("{label}/{path}");
                    if let Some(rank) = workspace::path_rank(&full, &query_lower) {
                        matches.push((rank, full));
                    }
                }
            }
            Err(_) => result.unavailable.push(label),
        }
    }
    // Prefer stack-root and repository-root files over equally ranked nested files.
    matches.sort_unstable_by(|(a, left), (b, right)| {
        a.cmp(b)
            .then_with(|| left.matches('/').count().cmp(&right.matches('/').count()))
            .then_with(|| left.cmp(right))
    });
    matches.dedup();
    result.paths = matches.into_iter().take(12).map(|(_, path)| path).collect();
    result
}

#[test]
fn stack_mentions_find_shared_and_member_files_before_substring_matches() {
    let stack = tempfile::tempdir().unwrap();
    let repo = tempfile::tempdir().unwrap();
    workspace::checked_git(repo.path(), &["init"]).unwrap();
    for root in [stack.path(), repo.path()] {
        std::fs::write(root.join("AGENTS.md"), "").unwrap();
    }
    std::fs::write(stack.path().join("stack.json"), "").unwrap();
    std::fs::create_dir(stack.path().join("notes")).unwrap();
    std::fs::write(stack.path().join("notes/guide.md"), "").unwrap();
    for n in 0..12 {
        std::fs::write(repo.path().join(format!("{n}-page.md")), "").unwrap();
    }
    let members = vec![(
        "1repo".into(),
        crate::stack_target::Target::Local,
        repo.path().display().to_string(),
    )];
    let search = |query| find_stack_paths(stack.path(), members.clone(), query).paths;
    assert_eq!(&search("age")[..2], ["AGENTS.md", "1repo/AGENTS.md"]);
    assert_eq!(search("1repo/agents"), ["1repo/AGENTS.md"]);
    assert_eq!(search("guide"), ["notes/guide.md"]);
    assert!(search("stack.json").is_empty());
}

#[test]
fn stack_path_lookup_keeps_local_matches_without_contacting_remote_members() {
    use crate::stack_target::Target;

    let fixture = tempfile::tempdir().unwrap();
    workspace::checked_git(fixture.path(), &["init"]).unwrap();
    std::fs::write(fixture.path().join("guide.md"), "guide").unwrap();
    let members = vec![
        (
            "healthy".into(),
            Target::Local,
            fixture.path().to_string_lossy().into_owned(),
        ),
        (
            "missing".into(),
            Target::Local,
            fixture.path().join("missing").display().to_string(),
        ),
        (
            "remote".into(),
            Target::Wsl {
                distro: "not-an-installed-distribution".into(),
            },
            "/missing".into(),
        ),
    ];
    let stack = tempfile::tempdir().unwrap();
    let general = find_stack_paths(stack.path(), members.clone(), "guide");
    assert_eq!(general.paths, ["healthy/guide.md"]);
    assert_eq!(general.unavailable, ["missing"]);
    assert_eq!(
        find_stack_paths(stack.path(), members, "HEALTHY/guide").paths,
        ["healthy/guide.md"]
    );
}
