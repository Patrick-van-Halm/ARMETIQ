use crate::workspace;
use serde::Serialize;

#[derive(Default, Serialize)]
pub struct WorkspacePathMatches {
    pub(super) paths: Vec<String>,
    unavailable: Vec<String>,
}

pub(super) fn find_stack_paths(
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
            // A plain @ search never starts WSL or connects to an SSH host.
            if !matches!(target, Target::Local) {
                continue;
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
                    let lower = full.to_lowercase();
                    let rank = if lower.starts_with(&query_lower) {
                        0
                    } else {
                        1
                    };
                    matches.push((rank, full));
                }
            }
            Err(_) => result.unavailable.push(label),
        }
    }
    matches.sort_unstable();
    matches.dedup();
    result.paths = matches.into_iter().take(12).map(|(_, path)| path).collect();
    result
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
    let general = find_stack_paths(members.clone(), "guide");
    assert_eq!(general.paths, ["healthy/guide.md"]);
    assert_eq!(general.unavailable, ["missing"]);
    assert_eq!(
        find_stack_paths(members, "HEALTHY/guide").paths,
        ["healthy/guide.md"]
    );
}
