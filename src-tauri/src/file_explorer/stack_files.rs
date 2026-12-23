use std::{
    fs,
    path::{Path, PathBuf},
};

use super::{Entry, mutations, sort_entries};

const UNAVAILABLE: &str = "This path is not available in the stack's files.";

// The stack is an application-owned directory, so never expose its manifests
// and linked-group storage as user files. Filter common secret paths at any depth.
fn visible_name(name: &str, top_level: bool) -> bool {
    if name.is_empty()
        || matches!(name, "." | "..")
        || name.contains(['/', '\\', ':'])
        || name.ends_with(['.', ' '])
        || name.chars().any(char::is_control)
    {
        return false;
    }
    let name = name.to_ascii_lowercase();
    !(top_level
        && matches!(
            name.as_str(),
            "stack.json" | "group.json" | "groups" | ".archived"
        )
        || matches!(
            name.as_str(),
            ".git"
                | ".ssh"
                | ".gnupg"
                | ".aws"
                | ".azure"
                | ".kube"
                | ".pi"
                | ".armetiq"
                | ".netrc"
                | ".npmrc"
                | ".pypirc"
                | "credentials"
                | "credentials.json"
                | "id_rsa"
                | "id_dsa"
                | "id_ecdsa"
                | "id_ed25519"
        )
        || name == ".env"
        || name.starts_with(".env.")
        || name.ends_with(".env")
        || [".pem", ".key", ".p12", ".pfx"]
            .iter()
            .any(|suffix| name.ends_with(suffix)))
}

fn root_path(root: &Path) -> Result<PathBuf, String> {
    if !mutations::entry_metadata(root)?.is_dir() {
        return Err(UNAVAILABLE.into());
    }
    root.canonicalize()
        .map_err(|err| format!("Could not open the stack folder: {err}"))
}

pub(super) fn location(root: &Path, path: &str) -> Result<(PathBuf, String), String> {
    if !path
        .split('/')
        .enumerate()
        .all(|(index, name)| visible_name(name, index == 0))
    {
        return Err(UNAVAILABLE.into());
    }
    let root = root_path(root)?;
    let target = mutations::resolve_entry(&root, path)?;
    // Check the filesystem spelling too, including Windows short-name aliases.
    let relative = target.strip_prefix(&root).map_err(|_| UNAVAILABLE)?;
    let parts: Vec<_> = relative
        .components()
        .map(|part| part.as_os_str().to_str().ok_or(UNAVAILABLE))
        .collect::<Result<_, _>>()?;
    if parts.is_empty()
        || !parts
            .iter()
            .enumerate()
            .all(|(index, name)| visible_name(name, index == 0))
    {
        return Err(UNAVAILABLE.into());
    }
    Ok((root, parts.join("/")))
}

pub(super) fn list(root: &Path, path: &str) -> Result<Vec<Entry>, String> {
    let dir = if path.is_empty() {
        root_path(root)?
    } else {
        let (root, path) = location(root, path)?;
        root.join(path)
    };
    let mut entries: Vec<_> = fs::read_dir(dir)
        .map_err(|err| format!("Could not read this folder: {err}"))?
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            if !visible_name(&name, path.is_empty()) {
                return None;
            }
            Some(Entry {
                name,
                dir: mutations::entry_metadata(&entry.path()).ok()?.is_dir(),
                project: false,
                read_only: false,
            })
        })
        .collect();
    sort_entries(&mut entries);
    Ok(entries)
}

#[test]
fn stack_and_linked_groups_browse_and_save_shared_user_files() {
    use super::{list_in, locate, mutate_in, preview, shell_actions, write_in};

    let fixture = tempfile::tempdir().unwrap();
    let id = uuid::Uuid::new_v4().hyphenated().to_string();
    let main = fixture.path().join(&id);
    let group = main.join("groups/feature");
    let repo = fixture.path().join("member");
    fs::create_dir(&repo).unwrap();
    fs::create_dir_all(&group).unwrap();
    fs::create_dir(main.join("notes")).unwrap();
    let member = serde_json::json!({
        "path": repo, "common": repo.join(".git"), "label": "repo", "target": {"kind": "local"}
    });
    fs::write(
        main.join("stack.json"),
        serde_json::json!({"id": id, "name": "Stack", "members": [&member]}).to_string(),
    )
    .unwrap();
    fs::write(
        group.join("group.json"),
        serde_json::json!({"branch": "feature", "members": [&member]}).to_string(),
    )
    .unwrap();
    for (name, text) in [
        ("AGENTS.md", "shared"),
        ("README.md", "ordinary"),
        ("notes/guide.md", "guide"),
        ("notes/.env.local", "secret"),
        (".archived", "marker"),
        ("repo", "collides"),
    ] {
        fs::write(main.join(name), text).unwrap();
    }
    fs::write(group.join("AGENTS.md"), "not shared").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(main.join("stack.json"), main.join("notes/link.txt")).unwrap();

    for checkout in [&main, &group] {
        let workspace = crate::stack::checkout(checkout, &main).unwrap();
        let top = list_in(&workspace, "").unwrap();
        assert_eq!(
            top.iter()
                .map(|entry| (entry.name.as_str(), entry.project))
                .collect::<Vec<_>>(),
            [
                ("repo", true),
                ("notes", false),
                ("AGENTS.md", false),
                ("README.md", false)
            ]
        );
        assert_eq!(
            list_in(&workspace, "notes")
                .unwrap()
                .iter()
                .map(|entry| entry.name.as_str())
                .collect::<Vec<_>>(),
            ["guide.md"]
        );
        assert_eq!(locate(&workspace, "repo").unwrap().0, repo);
        let (root, path) = locate(&workspace, "AGENTS.md").unwrap();
        let before = preview(&root, &path).unwrap();
        assert_eq!(before.text.as_deref(), Some("shared"));
        assert!(before.editable);
        assert_eq!(
            shell_actions::git_base(&workspace, "AGENTS.md").unwrap(),
            None
        );
        for path in [
            "stack.json",
            "STACK.JSON",
            "groups/feature/group.json",
            "notes/.env.local",
            "notes/../AGENTS.md",
            "AGENTS.md:stream",
            "notes/link.txt",
        ] {
            assert!(locate(&workspace, path).is_err(), "opened {path}");
            assert!(
                write_in(&workspace, fixture.path(), path, "blocked", None).is_err(),
                "saved {path}"
            );
        }
        assert!(mutate_in(&workspace, fixture.path(), "AGENTS.md", "delete", None).is_err());
    }
    let linked = crate::stack::checkout(&group, &main).unwrap();
    write_in(
        &linked,
        fixture.path(),
        "AGENTS.md",
        "updated",
        Some("shared"),
    )
    .unwrap();
    assert_eq!(
        fs::read_to_string(main.join("AGENTS.md")).unwrap(),
        "updated"
    );
    assert_eq!(
        fs::read_to_string(group.join("AGENTS.md")).unwrap(),
        "not shared"
    );
}
