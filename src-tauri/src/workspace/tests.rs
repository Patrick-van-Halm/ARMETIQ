use super::*;

#[test]
fn path_search_lists_nested_folders_once_and_respects_git_ignores() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path();
    assert_eq!(open(root, false).unwrap_err(), NOT_GIT_REPOSITORY);
    assert!(!root.join(".git").exists());
    open(root, true).unwrap();
    fs::create_dir_all(root.join("src/my folder")).unwrap();
    fs::create_dir(root.join("ignored")).unwrap();
    fs::write(root.join(".gitignore"), "ignored/\n").unwrap();
    for path in [
        "src/my folder/one.rs",
        "src/my folder/two.rs",
        "ignored/one.rs",
    ] {
        fs::write(root.join(path), "").unwrap();
    }

    assert_eq!(
        find_paths(root, "FOLDER").unwrap(),
        [
            "src/my folder/",
            "src/my folder/one.rs",
            "src/my folder/two.rs"
        ]
    );
    assert_eq!(
        find_paths(root, "src\\").unwrap(),
        [
            "src/",
            "src/my folder/",
            "src/my folder/one.rs",
            "src/my folder/two.rs"
        ]
    );
    assert!(find_paths(root, "ignored").unwrap().is_empty());
}

#[test]
fn worktree_folder_and_prefixed_branch_are_separate() {
    let fixture = tempfile::tempdir().unwrap();
    let main = fixture.path().join("main");
    let directory = fixture.path().join("worktrees");
    fs::create_dir(&main).unwrap();
    let workspace = open(&main, true).unwrap();
    checked_git(
        &main,
        &[
            "-c",
            "user.name=Armetiq Test",
            "-c",
            "user.email=armetiq@example.invalid",
            "commit",
            "--allow-empty",
            "--no-gpg-sign",
            "-m",
            "Fixture",
        ],
    )
    .unwrap();

    let projects = Projects::new();
    create_worktree(
        &workspace, &directory, "login", "fix/auth", "team/", &projects,
    )
    .unwrap();
    create_worktree(&workspace, &directory, "docs", "", "team/", &projects).unwrap();
    create_worktree(&workspace, &directory, "", "", "team/", &projects).unwrap();

    let branch_at = |folder: &str| open(&directory.join(folder), true).unwrap().branch.unwrap();
    assert_eq!(branch_at("login"), "team/fix/auth");
    assert_eq!(branch_at("docs"), "team/docs");
    let generated = fs::read_dir(&directory)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .find(|folder| folder.starts_with("armetiq-"))
        .unwrap();
    assert_eq!(branch_at(&generated), format!("team/{generated}"));
    assert!(
        create_worktree(
            &workspace, &directory, "other", "fix/auth", "team/", &projects
        )
        .is_err()
    );
    assert!(!directory.join("other").exists());
    let login = canonical_directory(&directory.join("login")).unwrap();
    rename_worktree(&workspace, &login, "team/fix/auth", "team/fix/Auth").unwrap();
    assert_eq!(branch_at("login"), "team/fix/Auth");
}

#[test]
fn restores_linked_checkout_without_falling_back_to_main() {
    let fixture = tempfile::tempdir().unwrap();
    let data = fixture.path().join("app-data");
    let main = fixture.path().join("main");
    fs::create_dir(&main).unwrap();
    let main_workspace = open(&main, true).unwrap();
    checked_git(
        &main,
        &[
            "-c",
            "user.name=Armetiq Test",
            "-c",
            "user.email=armetiq@example.invalid",
            "commit",
            "--allow-empty",
            "--no-gpg-sign",
            "-m",
            "Fixture",
        ],
    )
    .unwrap();
    let linked = main.join("linked");
    checked_git(&main, &["worktree", "add", "--detach", "linked"]).unwrap();
    assert!(restore(&data).unwrap().is_none());
    remember(&data, &main_workspace, Some("previous-session")).unwrap();
    remember(
        &data,
        &open(&linked, true).unwrap(),
        Some("selected-session"),
    )
    .unwrap();

    let (restored, session_id) = restore(&data).unwrap().unwrap();
    assert_eq!(session_id.as_deref(), Some("selected-session"));
    assert_eq!(restored.root, canonical_directory(&linked).unwrap());
    assert_eq!(restored.main_root, canonical_directory(&main).unwrap());
    assert!(restored.linked);
    assert_eq!(
        list_checkouts(&restored, &data)
            .unwrap()
            .into_iter()
            .map(|checkout| (checkout.root, checkout.branch))
            .collect::<Vec<_>>(),
        [
            (restored.main_root.clone(), main_workspace.branch),
            (restored.root.clone(), None)
        ]
    );
    assert_eq!(
        open_checkout(&restored.main_root, &restored.main_root)
            .unwrap()
            .root,
        restored.main_root
    );

    // Without its marker, this directory still resolves to the main repo in Git.
    fs::remove_file(linked.join(".git")).unwrap();
    assert!(restore(&data).is_err());
    assert!(!linked.join(".git").exists());
}

#[test]
fn removes_external_detached_worktree_only_when_its_commit_is_kept() {
    let fixture = tempfile::tempdir().unwrap();
    let main = fixture.path().join("main");
    fs::create_dir(&main).unwrap();
    let workspace = open(&main, true).unwrap();
    let commit = |root: &Path| {
        let args = ["-c", "user.name=T", "-c", "user.email=t@example.invalid"];
        let args = [
            &args[..],
            &["commit", "--allow-empty", "--no-gpg-sign", "-m", "x"],
        ]
        .concat();
        checked_git(root, &args).unwrap();
    };
    commit(&main);
    let managed = fixture.path().join("managed");
    for name in ["kept", "lost"] {
        let path = fixture.path().join(name);
        checked_git(
            &main,
            &["worktree", "add", "--detach", path.to_str().unwrap()],
        )
        .unwrap();
    }
    commit(&fixture.path().join("lost"));

    let checkouts = list_checkouts(&workspace, &managed).unwrap();
    assert_eq!(checkouts.len(), 3);
    assert!(
        checkouts[1..]
            .iter()
            .all(|c| c.worktree_action == Some(WorktreeAction::Delete))
    );
    let remove = |name: &str| {
        let root = canonical_directory(&fixture.path().join(name)).unwrap();
        remove_worktree(
            &workspace,
            &managed,
            &root,
            WorktreeAction::Delete,
            None,
            false,
            &Projects::new(),
        )
    };
    assert!(remove("lost").is_err());
    assert!(matches!(remove("kept"), Ok(WorktreeRemoval::Removed)));
    assert!(!fixture.path().join("kept").exists());
}

#[test]
fn dangling_single_worktree_requires_force_and_keeps_other_refs() {
    let fixture = tempfile::tempdir().unwrap();
    let main = fixture.path().join("main");
    fs::create_dir(&main).unwrap();
    let workspace = open(&main, true).unwrap();
    checked_git(
        &main,
        &[
            "-c",
            "user.name=T",
            "-c",
            "user.email=t@example.invalid",
            "commit",
            "--allow-empty",
            "--no-gpg-sign",
            "-m",
            "base",
        ],
    )
    .unwrap();
    let managed = fixture.path().join("worktrees");
    let projects = Projects::new();
    let root = create_worktree(&workspace, &managed, "feature", "", "", &projects).unwrap();
    checked_git(&main, &["update-ref", "-d", "refs/heads/feature"]).unwrap();
    let remove = |branch, force| {
        remove_worktree(
            &workspace,
            &managed,
            &root,
            WorktreeAction::Delete,
            Some(branch),
            force,
            &projects,
        )
    };
    assert!(matches!(
        remove("feature", false),
        Ok(WorktreeRemoval::NeedsForce(message)) if message.contains("branch no longer exists")
    ));
    assert!(remove("different-branch", true).is_err());
    assert!(root.is_dir());
    assert!(matches!(
        remove("feature", true),
        Ok(WorktreeRemoval::Removed)
    ));
    assert!(!root.exists());
    checked_git(&main, &["rev-parse", "--verify", "HEAD"]).unwrap();
}

#[test]
fn restores_child_project_and_runs_git_from_that_folder() {
    let fixture = tempfile::tempdir().unwrap();
    let repo = fixture.path().join("repo");
    let child = repo.join("packages/app");
    fs::create_dir_all(&child).unwrap();
    let parent = open(&repo, true).unwrap();
    let workspace = open(&child, false).unwrap();
    assert!(!workspace.initialized);
    assert_eq!(workspace.branch, parent.branch);
    let data = fixture.path().join("data");
    remember(&data, &workspace, None).unwrap();
    let (restored, _) = restore(&data).unwrap().unwrap();
    assert_eq!(restored.root, canonical_directory(&child).unwrap());
    assert_eq!(restored.main_root, restored.root);
    let prefix = checked_git(&restored.root, &["rev-parse", "--show-prefix"]).unwrap();
    assert_eq!(prefix.stdout, b"packages/app/\n");
    assert!(!child.join(".git").exists());
}
