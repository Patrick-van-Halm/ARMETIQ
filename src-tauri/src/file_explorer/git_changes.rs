use std::{collections::BTreeMap, path::Path};

use serde::Serialize;

/// New files are read to count their lines, so cap how many and how much.
const UNTRACKED_LIMIT: usize = 200;
const UNTRACKED_BYTES: u64 = 1024 * 1024;

#[derive(Default, Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FileDiff {
    pub(super) path: String,
    added: u64,
    deleted: u64,
    truncated: bool,
    more_files: bool,
}

/// Uncommitted changes under `root`, with paths relative to it. Empty outside a Git repository.
pub(super) fn changes(root: &Path) -> Result<Vec<FileDiff>, String> {
    read_changes(root, false)
}

pub(super) fn stack_changes(root: &Path) -> Result<Vec<FileDiff>, String> {
    read_changes(root, true)
}

fn read_changes(root: &Path, require_root: bool) -> Result<Vec<FileDiff>, String> {
    let inside = crate::workspace::git(
        root,
        &["rev-parse", "--is-inside-work-tree", "--show-prefix"],
    )?;
    if !inside.status.success() {
        let detail = String::from_utf8_lossy(&inside.stderr);
        if !require_root && detail.starts_with("fatal: not a git repository") {
            return Ok(Vec::new());
        }
        return Err(format!(
            "Could not find the Git worktree: {}",
            detail.trim()
        ));
    }
    if require_root && inside.stdout != b"true\n\n" {
        return Err("The saved folder is no longer the root of a Git checkout.".into());
    }
    if !inside.stdout.starts_with(b"true") {
        return Ok(Vec::new());
    }

    // Count staged and unstaged edits independently so one cannot hide the other.
    // Git uses the appropriate empty tree for --cached in an unborn repository.
    let mut files = BTreeMap::<String, FileDiff>::new();
    for mode in [Some("--cached"), None] {
        let args: Vec<_> = ["diff", "--numstat", "-z", "--no-renames", "--relative"]
            .into_iter()
            .chain(mode)
            .chain(["--"])
            .collect();
        let diff = crate::workspace::checked_git(root, &args)?;
        for change in parse_numstat(&diff.stdout) {
            let file = files.entry(change.path.clone()).or_default();
            file.path = change.path;
            file.added += change.added;
            file.deleted += change.deleted;
        }
    }

    let untracked =
        crate::workspace::checked_git(root, &["ls-files", "--others", "--exclude-standard", "-z"])?;
    let mut paths = untracked
        .stdout
        .split(|byte| *byte == 0)
        .filter(|path| !path.is_empty())
        .peekable();
    for index in 0..UNTRACKED_LIMIT {
        let Some(path) = paths.next() else { break };
        let path = String::from_utf8_lossy(path).into_owned();
        let (added, truncated) = super::read_prefix(root, &path, UNTRACKED_BYTES)
            .map_or((0, false), |(bytes, size)| {
                (line_count(&bytes), size > UNTRACKED_BYTES)
            });
        let file = files.entry(path.clone()).or_default();
        file.path = path;
        file.added += added;
        file.truncated = truncated;
        file.more_files = index + 1 == UNTRACKED_LIMIT && paths.peek().is_some();
    }
    Ok(files.into_values().collect())
}

/// Parses `git diff --numstat -z` without renames; binary files count as 0 lines.
fn parse_numstat(out: &[u8]) -> Vec<FileDiff> {
    out.split(|byte| *byte == 0)
        .filter_map(|record| {
            let mut parts = std::str::from_utf8(record).ok()?.splitn(3, '\t');
            let added = parts.next()?.parse().unwrap_or(0);
            let deleted = parts.next()?.parse().unwrap_or(0);
            let path = parts.next()?.to_owned();
            Some(FileDiff {
                path,
                added,
                deleted,
                ..FileDiff::default()
            })
        })
        .collect()
}

fn line_count(bytes: &[u8]) -> u64 {
    if super::is_binary(bytes) {
        return 0;
    }
    let breaks = bytes.iter().filter(|byte| **byte == b'\n').count() as u64;
    breaks + u64::from(bytes.last().is_some_and(|byte| *byte != b'\n'))
}

#[test]
fn stack_git_changes_reject_a_directory_that_is_not_its_own_checkout() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path();
    crate::workspace::checked_git(root, &["init"]).unwrap();
    let child = root.join("missing-member");
    std::fs::create_dir(&child).unwrap();
    std::fs::write(root.join("guide.md"), "guide").unwrap();
    assert_eq!(stack_changes(root).unwrap()[0].path, "guide.md");
    assert!(stack_changes(&child).is_err());
}

#[test]
fn untracked_link_outside_workspace_counts_no_lines() {
    #[cfg(unix)]
    use std::os::unix::fs::symlink;
    #[cfg(windows)]
    use std::os::windows::fs::symlink_file as symlink;

    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("repo");
    std::fs::create_dir(&root).unwrap();
    crate::workspace::checked_git(&root, &["init"]).unwrap();
    let outside = fixture.path().join("outside.txt");
    std::fs::write(&outside, "one\ntwo\n").unwrap();
    symlink(outside, root.join("link")).unwrap();

    assert_eq!(
        changes(&root).unwrap(),
        [FileDiff {
            path: "link".into(),
            ..FileDiff::default()
        }]
    );
}

#[test]
fn changes_include_unborn_and_staged_edits_without_duplicate_paths() {
    use crate::workspace::checked_git;
    use std::fs;

    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path();
    checked_git(root, &["init", "--object-format=sha256"]).unwrap();
    fs::write(root.join("edit"), "old\n").unwrap();
    fs::write(root.join("recreate"), "old\n").unwrap();
    checked_git(root, &["add", "--", "edit", "recreate"]).unwrap();
    assert_eq!(
        changes(root).unwrap(),
        ["edit", "recreate"].map(|path| FileDiff {
            path: path.into(),
            added: 1,
            ..FileDiff::default()
        })
    );

    checked_git(
        root,
        &[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.com",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "-m",
            "initial",
        ],
    )
    .unwrap();
    fs::write(root.join("edit"), "staged\n").unwrap();
    checked_git(root, &["add", "--", "edit"]).unwrap();
    fs::write(root.join("edit"), "old\n").unwrap();
    checked_git(root, &["rm", "--", "recreate"]).unwrap();
    fs::write(root.join("recreate"), "new\n").unwrap();
    let files = changes(root).unwrap();
    assert_eq!(files.len(), 2);
    assert_eq!(
        (files[0].path.as_str(), files[0].added, files[0].deleted),
        ("edit", 2, 2)
    );
    assert_eq!(
        (files[1].path.as_str(), files[1].added, files[1].deleted),
        ("recreate", 1, 1)
    );
}

#[test]
fn untracked_caps_are_reported() {
    use std::fs;

    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path();
    crate::workspace::checked_git(root, &["init"]).unwrap();
    fs::write(
        root.join("00-large"),
        vec![b'\n'; UNTRACKED_BYTES as usize + 1],
    )
    .unwrap();
    for index in 0..UNTRACKED_LIMIT {
        fs::write(root.join(format!("file-{index:03}")), "").unwrap();
    }
    let files = changes(root).unwrap();
    assert_eq!(files.len(), UNTRACKED_LIMIT);
    assert_eq!(files[0].added, UNTRACKED_BYTES);
    assert!(files[0].truncated);
    assert!(files.last().unwrap().more_files);
}

#[test]
fn reads_numstat_and_line_counts() {
    assert_eq!(
        parse_numstat(b"3\t1\tsrc/a.rs\0-\t-\timg.png\0"),
        [
            FileDiff {
                path: "src/a.rs".into(),
                added: 3,
                deleted: 1,
                ..FileDiff::default()
            },
            FileDiff {
                path: "img.png".into(),
                ..FileDiff::default()
            },
        ]
    );
    assert_eq!(line_count(b"a\nb"), 2);
    assert_eq!(line_count(b"a\n"), 1);
    assert_eq!(line_count(b""), 0);
    assert_eq!(line_count(b"a\0b"), 0);
}
