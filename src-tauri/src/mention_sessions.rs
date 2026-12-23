//! Saved sessions from every known workspace, for `#` session mentions.

use std::{
    collections::HashSet,
    fs::{self, OpenOptions},
    path::{Path, PathBuf},
};

use jiff::{Timestamp, civil::Date, tz::TimeZone};
use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use uuid::Uuid;

use crate::{
    remote_server::ssh_location,
    run_blocking,
    session_store::{app_data, checkout_key, load_sessions, workspace_sessions},
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnownCheckout {
    root: PathBuf,
    main_root: PathBuf,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MentionSession {
    id: String,
    title: String,
    root: PathBuf,
    main_root: PathBuf,
    last_user_message_at: Option<u64>,
    stack_name: Option<String>,
}

#[derive(Serialize)]
struct MentionDay {
    date: Date,
    start: i64,
    end: i64,
}

fn yesterday(today: Date, zone: TimeZone) -> Result<MentionDay, jiff::Error> {
    let date = today.yesterday()?;
    Ok(MentionDay {
        date,
        start: date.to_zoned(zone.clone())?.timestamp().as_millisecond(),
        end: today.to_zoned(zone)?.timestamp().as_millisecond(),
    })
}

/// The session reader accepts day scopes only if the desktop host recorded a grant.
pub(crate) fn grant_yesterday(current: &Path) -> Result<Uuid, String> {
    let day = TimeZone::try_system()
        .and_then(|zone| yesterday(Timestamp::now().to_zoned(zone.clone()).date(), zone))
        .map_err(|error| {
            format!("Could not determine yesterday in your local time zone: {error}")
        })?;
    let token = Uuid::new_v4();
    let file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(current.join(format!(".session-day-{token}.json")))
        .map_err(|error| format!("Could not save your session mention: {error}"))?;
    serde_json::to_writer(file, &day)
        .map_err(|error| format!("Could not save your session mention: {error}"))?;
    Ok(token)
}

#[cfg(test)]
#[test]
fn yesterday_uses_local_midnights_on_dst_changes() {
    let zone = TimeZone::posix("EST5EDT,M3.2.0,M11.1.0").unwrap();
    for (today, date, start, end) in [
        (
            "2025-03-10",
            "2025-03-09",
            "2025-03-09T05:00:00Z",
            "2025-03-10T04:00:00Z",
        ),
        (
            "2025-11-03",
            "2025-11-02",
            "2025-11-02T04:00:00Z",
            "2025-11-03T05:00:00Z",
        ),
    ] {
        let grant = yesterday(today.parse().unwrap(), zone.clone()).unwrap();
        assert_eq!(grant.date, date.parse::<Date>().unwrap());
        assert_eq!(
            grant.start,
            start.parse::<Timestamp>().unwrap().as_millisecond()
        );
        assert_eq!(
            grant.end,
            end.parse::<Timestamp>().unwrap().as_millisecond()
        );
    }
}

/// Local managed worktrees, including those older builds created directly in `worktrees`.
fn managed_worktrees(data: &Path, main_root: &Path) -> Vec<PathBuf> {
    if ssh_location(main_root).is_some() {
        return Vec::new();
    }
    let Ok(key) = checkout_key(main_root) else {
        return Vec::new();
    };
    fs::read_dir(data.join("worktrees").join(key))
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
        .map(|entry| entry.path())
        .collect()
}

pub(crate) struct HistoryCheckout {
    pub root: PathBuf,
    pub main_root: PathBuf,
    pub stack_name: Option<String>,
}

pub(crate) fn known_checkouts(data: &Path, known: Vec<KnownCheckout>) -> Vec<HistoryCheckout> {
    let mut checkouts: Vec<HistoryCheckout> = Vec::new();
    let mut add = |root: PathBuf, main_root: &Path, stack_name: Option<&str>| {
        if !checkouts.iter().any(|known| known.root == root) {
            checkouts.push(HistoryCheckout {
                root,
                main_root: main_root.to_path_buf(),
                stack_name: stack_name.map(str::to_owned),
            });
        }
    };
    for stack in crate::stack::list(data).unwrap_or_default() {
        let Ok(workspace) = crate::stack::open(data, &stack.id) else {
            continue;
        };
        let name = workspace.stack_name.as_deref();
        add(workspace.main_root.clone(), &workspace.main_root, name);
        for (root, _) in crate::stack::checkouts(&workspace).unwrap_or_default() {
            add(root, &workspace.main_root, name);
        }
    }
    let mains: Vec<PathBuf> = known.iter().map(|c| c.main_root.clone()).collect();
    for KnownCheckout { root, main_root } in known {
        add(root, &main_root, None);
    }
    for main_root in mains {
        add(main_root.clone(), &main_root, None);
        for worktree in managed_worktrees(data, &main_root) {
            add(worktree, &main_root, None);
        }
    }
    checkouts
}

fn list(data: &Path, known: Vec<KnownCheckout>) -> Vec<MentionSession> {
    let mut seen = HashSet::new();
    let mut found = Vec::new();
    for HistoryCheckout {
        root,
        main_root,
        stack_name,
    } in known_checkouts(data, known)
    {
        let Ok(dir) = workspace_sessions(data, &root) else {
            continue;
        };
        for session in load_sessions(&dir).unwrap_or_default() {
            if session.archived || session.empty || !seen.insert(session.id.clone()) {
                continue;
            }
            found.push(MentionSession {
                id: session.id,
                title: session.title,
                root: root.clone(),
                main_root: main_root.clone(),
                stack_name: stack_name.clone(),
                last_user_message_at: session.last_user_message_at.or(Some(session.updated_at)),
            });
        }
    }
    found.sort_by_key(|session| std::cmp::Reverse(session.last_user_message_at));
    found
}

/// Lists unarchived sessions in known repository checkouts and saved stacks,
/// most recent user message first.
#[tauri::command]
pub async fn list_mention_sessions(
    app: AppHandle,
    checkouts: Vec<KnownCheckout>,
) -> Result<Vec<MentionSession>, String> {
    let data = app_data(&app)?;
    run_blocking(move || Ok(list(&data, checkouts))).await
}

#[cfg(test)]
#[test]
fn lists_sessions_across_workspaces_by_last_user_message() {
    let data = tempfile::tempdir().unwrap();
    let id = |n| uuid::Uuid::from_u128(n).hyphenated().to_string();
    let a = PathBuf::from(r"C:\work\a");
    let wsl = PathBuf::from(r"\\wsl.localhost\Ubuntu\home\me\b");
    let worktree = data
        .path()
        .join("worktrees")
        .join(checkout_key(&a).unwrap())
        .join("feature");
    fs::create_dir_all(&worktree).unwrap();
    let ssh = PathBuf::from(r"\\?\armetiq-ssh\me@host:22\home\me\repo");
    let ssh_worktree = PathBuf::from(r"\\?\armetiq-ssh\me@host:22\home\me\trees\feature");
    let stack = data.path().join("stacks").join(id(10));
    let group = stack.join("groups").join("feature");
    fs::create_dir_all(&group).unwrap();
    let member = serde_json::json!({
        "path": a, "common": a.join(".git"), "target": {"kind": "local"}
    });
    fs::write(
        stack.join("stack.json"),
        serde_json::json!({"id": id(10), "name": "My stack", "members": [&member]}).to_string(),
    )
    .unwrap();
    fs::write(
        group.join("group.json"),
        serde_json::json!({"branch": "feature", "members": [&member]}).to_string(),
    )
    .unwrap();
    let write = |root: &Path, n, time: u64, archived: bool| {
        let dir = workspace_sessions(data.path(), root).unwrap().join(id(n));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("title.txt"), format!("Session {n}")).unwrap();
        let line = format!(
            r#"{{"type":"message","message":{{"role":"user","content":"hi","timestamp":{time}}}}}"#
        );
        fs::write(dir.join("log.jsonl"), format!("{line}\n")).unwrap();
        if archived {
            crate::session_store::archive_session(&dir).unwrap();
        }
    };
    write(&a, 1, 100, false);
    write(&wsl, 2, 300, false);
    write(&worktree, 3, 200, false);
    write(&a, 4, 400, true);
    write(&ssh_worktree, 5, 500, false);
    write(&stack, 6, 600, false);
    write(&group, 7, 700, false);
    let known = [(&a, &a), (&wsl, &wsl), (&ssh_worktree, &ssh)]
        .map(|(root, main_root)| KnownCheckout {
            root: root.clone(),
            main_root: main_root.clone(),
        })
        .into();
    let found = list(data.path(), known);
    let ids: Vec<_> = found.iter().map(|session| session.id.clone()).collect();
    assert_eq!(ids, [id(7), id(6), id(5), id(2), id(3), id(1)]);
    assert_eq!(found[0].main_root, stack);
    assert_eq!(found[0].root, group);
    assert_eq!(found[0].stack_name.as_deref(), Some("My stack"));
    assert_eq!(found[2].main_root, ssh);
    assert_eq!(found[2].root, ssh_worktree);
    assert_eq!(found[4].main_root, a);
    assert_eq!(found[4].root, worktree);
}
