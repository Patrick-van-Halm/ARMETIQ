use super::{
    ARCHIVED, GROUP, Member, STACK, Stack, checkout_workspace, error, member_indices, read,
    resolve, root, same_host, same_path, target_label,
};
use crate::{Host, HostState, run_blocking, session_pool, session_store::app_data, tool_settings};
use serde_json::{Value, json};
use std::{fs, io::ErrorKind, path::Path};
use tauri::{AppHandle, Emitter, State};

#[tauri::command]
pub(crate) async fn update_stack(
    app: AppHandle,
    host: State<'_, Host>,
    id: String,
    expected_members: Vec<Member>,
    members: Vec<Member>,
) -> Result<Stack, String> {
    if !(2..=20).contains(&members.len()) {
        return Err("Choose 2 to 20 repositories for the stack.".into());
    }
    let data = app_data(&app)?;
    let host = host.inner().clone();
    run_blocking(move || {
        let dir = root(&data, &id)?;
        let (_, before) = definition(&dir, &id, &expected_members)?;
        let resolved = resolve_members(
            &data,
            members.iter().map(|member| {
                // Retain saved labels and verify the identity of an existing checkout.
                before
                    .members
                    .iter()
                    .find(|saved| same_location(saved, member))
                    .unwrap_or(member)
            }),
        )?;

        // Skill edits take this lock before the host lock.
        let _settings = tool_settings::EDIT.lock().map_err(|_| "Settings are unavailable.")?;
        let mut state = host.lock()?;
        let (stack, changed) = apply(&data, &dir, &id, &expected_members, resolved, &mut state)?;
        if changed {
            session_pool::discard(state.spare.take_if(|spare| spare.main_root() == dir));
            state.sessions.retain(|_, session| {
                if session.main_root != dir {
                    return true;
                }
                let _ = app.emit_to(
                    "main",
                    "pi-event",
                    json!({
                        "processId": session.process_id,
                        "event": {"type": "host_exit", "message": "Stack repositories changed. Reopen this session to continue."},
                    }),
                );
                false
            });
            if state.active.as_ref().is_some_and(|id| !state.sessions.contains_key(id)) {
                state.active = None;
            }
        }
        Ok(stack)
    })
    .await
}

pub(super) fn resolve_members<'a>(
    data: &Path,
    members: impl ExactSizeIterator<Item = &'a Member>,
) -> Result<Vec<Member>, String> {
    let trust = data.join("ssh");
    let mut resolved: Vec<Member> = Vec::with_capacity(members.len());
    for member in members {
        let candidate = resolve(member, &trust).map_err(|e| {
            error(
                &format!("{} {}", target_label(&member.target), member.path),
                e,
            )
        })?;
        if resolved.iter().any(|prior| {
            same_host(&prior.target, &candidate.target)
                && same_path(&candidate.target, &prior.common, &candidate.common)
        }) {
            return Err(format!(
                "{} is already in the stack through another checkout.",
                candidate.path
            ));
        }
        resolved.push(candidate);
    }
    Ok(resolved)
}

fn definition(dir: &Path, id: &str, expected: &[Member]) -> Result<(Value, Stack), String> {
    let path = dir.join(STACK);
    if !fs::symlink_metadata(dir).is_ok_and(|entry| entry.is_dir())
        || !fs::symlink_metadata(&path).is_ok_and(|entry| entry.is_file())
    {
        return Err("Could not find the saved stack definition.".into());
    }
    match fs::symlink_metadata(dir.join(ARCHIVED)) {
        Ok(_) => return Err("Restore this stack before editing its repositories.".into()),
        Err(err) if err.kind() == ErrorKind::NotFound => {}
        Err(err) => return Err(error("Could not check the stack archive", err)),
    }
    let value: Value = read(&path)?;
    let stack: Stack =
        serde_json::from_value(value.clone()).map_err(|e| error("Invalid saved stack data", e))?;
    if stack.id != id {
        return Err("Saved stack has an invalid identity.".into());
    }
    if stack.members != expected {
        return Err(
            "This stack's repositories have changed. Reopen Edit repositories and try again."
                .into(),
        );
    }
    Ok((value, stack))
}

pub(super) fn apply(
    data: &Path,
    dir: &Path,
    id: &str,
    expected: &[Member],
    members: Vec<Member>,
    state: &mut HostState,
) -> Result<(Stack, bool), String> {
    let (mut value, mut stack) = definition(dir, id, expected)?;
    if stack.members == members {
        return Ok((stack, false));
    }
    let preserved_index = |index: usize| {
        stack
            .members
            .get(index)
            .zip(members.get(index))
            .is_some_and(|(before, after)| {
                same_location(before, after)
                    && same_path(&before.target, &before.common, &after.common)
            })
    };
    check_groups(dir, &stack, preserved_index)?;
    let changed =
        (0..stack.members.len().max(members.len())).filter(|&index| !preserved_index(index));
    if tool_settings::stack_scopes_have_settings(data, id, changed)? {
        return Err("Clear the affected repositories' skill overrides and project skill permissions in Settings before changing their positions or removing them.".into());
    }
    for session in state
        .sessions
        .values()
        .filter(|session| session.main_root == dir)
    {
        if !session.process.can_close()? {
            return Err("Wait for this stack's sessions to finish working, then try again.".into());
        }
    }
    let saved_members = value["members"]
        .as_array()
        .ok_or("Invalid saved stack members.")?;
    let updated = members
        .iter()
        .map(|member| {
            if let Some(index) = stack.members.iter().position(|saved| saved == member) {
                Ok(saved_members[index].clone())
            } else {
                serde_json::to_value(member).map_err(|e| error("Could not encode stack data", e))
            }
        })
        .collect::<Result<Vec<_>, _>>()?;
    value["members"] = Value::Array(updated);
    stack.members = members;
    let refreshed = state
        .workspace
        .as_ref()
        .filter(|workspace| workspace.root == dir)
        .map(|_| checkout_workspace(dir, dir, &stack, None))
        .transpose()?;
    let mut file = tempfile::NamedTempFile::new_in(dir)
        .map_err(|e| error("Could not prepare stack data", e))?;
    serde_json::to_writer(file.as_file_mut(), &value)
        .map_err(|e| error("Could not encode stack data", e))?;
    file.as_file()
        .sync_all()
        .map_err(|e| error("Could not save stack data", e))?;
    file.persist(dir.join(STACK))
        .map_err(|e| error("Could not save stack data", e.error))?;
    if let Some(workspace) = refreshed {
        state.workspace = Some(workspace);
    }
    Ok((stack, true))
}

fn same_location(left: &Member, right: &Member) -> bool {
    left.target == right.target && same_path(&left.target, &left.path, &right.path)
}

fn check_groups(
    dir: &Path,
    stack: &Stack,
    preserved_index: impl Fn(usize) -> bool,
) -> Result<(), String> {
    let groups = match fs::read_dir(dir.join("groups")) {
        Ok(groups) => groups,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(()),
        Err(err) => return Err(error("Could not list stack worktrees", err)),
    };
    for group in groups {
        let path = group
            .map_err(|e| error("Could not list stack worktrees", e))?
            .path();
        let file = path.join(GROUP);
        match fs::symlink_metadata(&file) {
            Ok(entry) if entry.is_file() => {}
            Ok(_) => return Err("A stack worktree has an invalid saved definition.".into()),
            Err(err) if matches!(err.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) => {
                continue;
            }
            Err(err) => return Err(error("Could not check the stack worktree", err)),
        }
        let group: super::Group = read(&file)?;
        if member_indices(stack, &group.members)?
            .into_iter()
            .any(|index| !preserved_index(index))
        {
            return Err("This edit would move or remove a repository used by a stack worktree. Keep those repositories in their original positions, or delete the affected worktree group first.".into());
        }
    }
    Ok(())
}
