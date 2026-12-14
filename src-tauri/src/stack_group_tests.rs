use super::*;

fn git(runner: &Runner<'_>, cwd: &str, args: &[&str]) -> String {
    text(runner.git(cwd, args).unwrap())
        .unwrap()
        .trim_end()
        .into()
}

fn fixture_members(runner: &Runner<'_>) -> Vec<Member> {
    let mut members = Vec::new();
    for label in ["first", "omitted", "last"] {
        let path = runner.trust_dir.join(label);
        fs::create_dir(&path).unwrap();
        let path = path.to_str().unwrap();
        git(runner, path, &["init", "--quiet", "--template="]);
        for message in ["base", "current"] {
            git(
                runner,
                path,
                &[
                    "-c",
                    "user.name=Fixture",
                    "-c",
                    "user.email=fixture@example.invalid",
                    "commit",
                    "--quiet",
                    "--allow-empty",
                    "-m",
                    message,
                ],
            );
        }
        git(runner, path, &["branch", "older", "HEAD^"]);
        members.push(Member {
            path: path.into(),
            target: Target::Local,
            common: String::new(),
            label: label.into(),
        });
    }
    members
}

fn create_selected_group(data: &Path, main: &Workspace) -> PathBuf {
    create_worktrees(
        data,
        main,
        "example",
        "feature",
        "",
        Some(WorktreeSelection {
            checkout: main.root.clone(),
            members: vec![
                WorktreeMemberSelection {
                    index: 2,
                    base: "older".into(),
                },
                WorktreeMemberSelection {
                    index: 0,
                    base: "".into(),
                },
            ],
        }),
    )
    .unwrap()
}

fn assert_group_refuses_unsafe_changes(
    runner: &Runner<'_>,
    edit: &GroupManagement,
    first: &str,
    last: &str,
    source: &str,
) {
    let data = runner.trust_dir;
    let untracked = Path::new(last).join("untracked");
    fs::write(&untracked, "keep me").unwrap();
    assert!(
        edit.rename(data, "feature", "renamed")
            .unwrap_err()
            .contains("untracked")
    );
    assert!(edit.remove(data).unwrap_err().contains("untracked"));
    assert_eq!(git(runner, first, &["branch", "--show-current"]), "feature");
    assert_eq!(fs::read_to_string(&untracked).unwrap(), "keep me");
    fs::remove_file(untracked).unwrap();

    git(runner, last, &["switch", "older"]);
    assert!(
        edit.remove(data)
            .unwrap_err()
            .contains("registration or checked-out branch")
    );
    assert!(Path::new(first).is_dir());
    git(runner, last, &["switch", "feature"]);

    let moved = data.join("moved");
    git(
        runner,
        source,
        &["worktree", "move", last, moved.to_str().unwrap()],
    );
    fs::create_dir(last).unwrap();
    let unrelated = Path::new(last).join("unrelated");
    fs::write(&unrelated, "leave this folder alone").unwrap();
    assert!(edit.remove(data).unwrap_err().contains("another worktree"));
    assert_eq!(
        fs::read_to_string(&unrelated).unwrap(),
        "leave this folder alone"
    );
    assert!(Path::new(first).is_dir());
    fs::remove_file(unrelated).unwrap();
    fs::remove_dir(last).unwrap();
    git(
        runner,
        source,
        &["worktree", "move", moved.to_str().unwrap(), last],
    );
}

fn assert_selected_members(
    runner: &Runner<'_>,
    main: &Workspace,
    root: &Path,
    group: &Group,
    stack_id: &str,
) {
    assert_eq!(
        group
            .members
            .iter()
            .map(|member| member.label.as_str())
            .collect::<Vec<_>>(),
        ["first", "last"]
    );
    assert_eq!(
        worker_skill_scopes(&main.root, &root.join(GROUP)).unwrap(),
        [0, 2].map(|index| crate::tool_settings::stack_scope(stack_id, index))
    );
    let first = &group.members[0].path;
    let last = &group.members[1].path;
    assert_eq!(git(runner, first, &["log", "-1", "--format=%s"]), "current");
    assert_eq!(git(runner, last, &["log", "-1", "--format=%s"]), "base");
}

#[test]
fn selective_group_uses_requested_bases_and_preserves_work_when_managed() {
    let fixture = tempfile::tempdir().unwrap();
    let data = fixture.path();
    let runner = Runner {
        target: &Target::Local,
        trust_dir: data,
    };
    let members = fixture_members(&runner);
    let stack = save(data, "Fixture", &members).unwrap();
    let main = open(data, &stack.id).unwrap();
    let root = create_selected_group(data, &main);
    let (_, Some(group)) = snapshot(&root, &main.root).unwrap() else {
        panic!("group not saved")
    };
    assert_selected_members(&runner, &main, &root, &group, &stack.id);
    let first = &group.members[0].path;
    let last = &group.members[1].path;

    let edit = GroupManagement::load(&main, &root).unwrap();
    let current = checkout(&root, &main.root).unwrap();
    let state = crate::HostState {
        workspace: Some(current),
        ..Default::default()
    };
    assert!(
        edit.require_idle(data, &state)
            .unwrap_err()
            .contains("Switch away")
    );
    assert!(
        edit.rename(data, "stale", "renamed")
            .unwrap_err()
            .contains("has changed")
    );

    assert_group_refuses_unsafe_changes(&runner, &edit, first, last, &stack.members[2].path);

    assert_eq!(edit.rename(data, "feature", "renamed").unwrap(), "renamed");
    assert_eq!(
        git(&runner, first, &["branch", "--show-current"]),
        "renamed"
    );
    assert_eq!(git(&runner, last, &["branch", "--show-current"]), "renamed");
    let edit = GroupManagement::load(&main, &root).unwrap();
    assert_eq!(edit.branch(), "renamed");
    edit.remove(data).unwrap();
    assert!(!root.join(GROUP).exists() && !Path::new(first).exists() && !Path::new(last).exists());
    for index in [0, 2] {
        assert!(
            !git(
                &runner,
                &members[index].path,
                &["branch", "--list", "renamed"]
            )
            .is_empty()
        );
    }
    assert!(git(&runner, &members[1].path, &["branch", "--list", "renamed"]).is_empty());
}
