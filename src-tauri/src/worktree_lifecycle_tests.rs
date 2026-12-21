use super::*;
use workspace::{Workspace, WorktreeAction, WorktreeRemoval};

fn repository(root: &Path) -> Workspace {
    fs::create_dir(root).unwrap();
    let repo = workspace::open(root, true).unwrap();
    fs::write(root.join(".gitignore"), "copy-source/\n").unwrap();
    workspace::checked_git(root, &["add", ".gitignore"]).unwrap();
    workspace::checked_git(
        root,
        &[
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@example.invalid",
            "commit",
            "--no-gpg-sign",
            "-m",
            "Fixture",
        ],
    )
    .unwrap();
    fs::create_dir(root.join("copy-source")).unwrap();
    fs::write(root.join("copy-source/private.txt"), "main-only data").unwrap();
    repo
}

fn settings(workspace: &Workspace, after_create: &str, before_remove: &str) -> Projects {
    serde_json::from_value(serde_json::json!({
        (workspace.main_root.to_str().unwrap()): {
            "copyIgnoredPaths": ["copy-source/", ".missing"],
            "afterCreate": after_create,
            "beforeRemove": before_remove
        }
    }))
    .unwrap()
}

#[test]
fn lifecycle_copies_before_setup_and_cleans_before_git_removal() {
    let fixture = tempfile::tempdir().unwrap();
    let main = repository(&fixture.path().join("main"));
    let managed = fixture.path().join("worktrees");
    let (prepare, clean) = if cfg!(windows) {
        (
            "copy copy-source\\private.txt setup.txt >nul",
            "del /q setup.txt\nrmdir /s /q copy-source",
        )
    } else {
        (
            "cp copy-source/private.txt setup.txt",
            "rm setup.txt\nrm -r copy-source",
        )
    };
    let projects = settings(&main, prepare, clean);
    let worktree =
        workspace::create_worktree(&main, &managed, "feature", "", "", &projects).unwrap();
    assert_eq!(
        fs::read_to_string(worktree.join("setup.txt")).unwrap(),
        "main-only data"
    );
    assert!(matches!(
        workspace::remove_worktree(
            &main,
            &managed,
            &worktree,
            WorktreeAction::Delete,
            Some("feature"),
            false,
            &projects
        )
        .unwrap(),
        WorktreeRemoval::Removed
    ));
    assert!(!worktree.exists());
    assert_eq!(
        fs::read_to_string(main.root.join("copy-source/private.txt")).unwrap(),
        "main-only data"
    );
    assert!(!main.root.join("setup.txt").exists());
}

#[test]
fn lifecycle_will_not_recopy_tracked_content_from_an_ignored_directory() {
    let fixture = tempfile::tempdir().unwrap();
    let main = repository(&fixture.path().join("main"));
    workspace::checked_git(&main.root, &["add", "--force", "copy-source/private.txt"]).unwrap();
    let managed = fixture.path().join("worktrees");
    let projects = settings(&main, "echo setup>setup.txt", "");
    let error =
        workspace::create_worktree(&main, &managed, "feature", "", "", &projects).unwrap_err();
    assert!(error.contains("tracked files"), "{error}");
    let worktree = managed.join("feature");
    assert!(worktree.join(".git").is_file());
    assert!(!worktree.join("copy-source").exists());
    assert!(!worktree.join("setup.txt").exists());
    assert_eq!(
        fs::read_to_string(main.root.join("copy-source/private.txt")).unwrap(),
        "main-only data"
    );
}
