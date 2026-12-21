use super::{
    ARCHIVED, GROUP, GroupManagement, Member, STACK, Stack, checkout_workspace, error, read,
    resolve, root, same_host, same_path, target_label,
};
use crate::{
    Host, conversation_history, desktop_preferences, run_blocking, session_pool,
    session_store::{app_data, archive_conversations, workspace_sessions},
    tool_settings,
    workspace::WorktreeRemoval,
    worktree_lifecycle::Projects,
    worktree_removal::{CheckoutReservation, RemovalScope, WorktreeRemovalOutcome},
};
use serde::Serialize;
use serde_json::{Value, json};
use std::{fs, io::ErrorKind, path::Path};
use tauri::{AppHandle, Emitter, State};

#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum StackUpdate {
    Saved(Stack),
    Confirmation(WorktreeRemovalOutcome),
}

pub(super) struct Edit<'a> {
    pub host: &'a Host,
    pub projects: &'a Projects,
    pub force: bool,
    pub app: Option<&'a AppHandle>,
}

#[tauri::command]
pub(crate) async fn update_stack(
    app: AppHandle,
    host: State<'_, Host>,
    id: String,
    expected_members: Vec<Member>,
    members: Vec<Member>,
    force: Option<bool>,
) -> Result<StackUpdate, String> {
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

        let projects = desktop_preferences::worktree_projects(app.clone())?;
        let edit = Edit {
            host: &host,
            projects: &projects,
            force: force.unwrap_or(false),
            app: Some(&app),
        };
        // Skill edits take this lock before the host lock.
        let _settings = tool_settings::EDIT
            .lock()
            .map_err(|_| "Settings are unavailable.")?;
        apply(&data, &dir, &id, &expected_members, resolved, edit)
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
    edit: Edit<'_>,
) -> Result<StackUpdate, String> {
    let mut state = edit.host.lock()?;
    state.require_worktree_layout_available(dir)?;
    let (mut value, mut stack) = definition(dir, id, expected)?;
    if stack.members == members {
        return Ok(StackUpdate::Saved(stack));
    }
    let positions: Vec<_> = stack
        .members
        .iter()
        .map(|old| {
            members.iter().position(|new| {
                same_location(old, new) && same_path(&old.target, &old.common, &new.common)
            })
        })
        .collect();
    let changed = (0..stack.members.len().max(members.len()))
        .filter(|&index| positions.get(index) != Some(&Some(index)));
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
    let changes = plan_groups(dir, &positions)?;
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
    let refreshed = checkout_workspace(dir, dir, &stack, None)?;
    let mut file = tempfile::NamedTempFile::new_in(dir)
        .map_err(|e| error("Could not prepare stack data", e))?;
    serde_json::to_writer(file.as_file_mut(), &value)
        .map_err(|e| error("Could not encode stack data", e))?;
    file.as_file()
        .sync_all()
        .map_err(|e| error("Could not save stack data", e))?;
    let removed = changes
        .iter()
        .map(|change| &change.removed)
        .collect::<Vec<_>>();
    let mut roots = Vec::new();
    for group in &removed {
        roots.extend(group.member_roots()?);
    }
    if let Some((first, rest)) = roots.split_first() {
        let affected = RemovalScope::new(dir, first, rest);
        if state
            .workspace
            .as_ref()
            .is_some_and(|workspace| affected.includes_workspace(workspace))
        {
            return Err(
                "Switch away from the affected worktree before editing repositories.".into(),
            );
        }
        for session in state.sessions.values() {
            if session.process.is_open()?
                && affected.includes_checkout(data, &session.root, &session.main_root)?
            {
                return Err(
                    "Close open sessions in the affected worktree before editing repositories."
                        .into(),
                );
            }
        }
    }
    // Reserve the stack layout as well as the actual member directories while Git runs.
    let scope = RemovalScope::new(dir, dir, &roots);
    let spare = state
        .spare
        .take_if(|spare| scope.includes_root(spare.root()));
    let _reservation = CheckoutReservation::acquire(edit.host, state, dir, scope)?;
    session_pool::discard(spare);
    if let WorktreeRemoval::NeedsForce(message) =
        GroupManagement::remove_checkouts(&removed, data, edit.projects, edit.force)?
    {
        return Ok(StackUpdate::Confirmation(
            WorktreeRemovalOutcome::NeedsForce { message },
        ));
    }
    let mut state = edit.host.lock()?;
    for change in changes {
        change.commit(data, dir, &stack.name)?;
    }
    file.persist(dir.join(STACK))
        .map_err(|e| error("Could not save stack data", e.error))?;
    if state
        .workspace
        .as_ref()
        .is_some_and(|workspace| workspace.root == dir)
    {
        state.workspace = Some(refreshed);
    }
    session_pool::discard(state.spare.take_if(|spare| spare.main_root() == dir));
    state.sessions.retain(|_, session| {
                if session.main_root != dir {
                    return true;
                }
                if let Some(app) = edit.app { let _ = app.emit_to(
                    "main",
                    "pi-event",
                    json!({
                        "processId": session.process_id,
                        "event": {"type": "host_exit", "message": "Stack repositories changed. Reopen this session to continue."},
                    }),
                ); }
                false
            });
    if state
        .active
        .as_ref()
        .is_some_and(|id| !state.sessions.contains_key(id))
    {
        state.active = None;
    }

    Ok(StackUpdate::Saved(stack))
}

fn same_location(left: &Member, right: &Member) -> bool {
    left.target == right.target && same_path(&left.target, &left.path, &right.path)
}

struct GroupChange {
    removed: GroupManagement,
    path: std::path::PathBuf,
    replacement: Option<tempfile::NamedTempFile>,
}

impl GroupChange {
    fn commit(self, data: &Path, dir: &Path, name: &str) -> Result<(), String> {
        if let Some(file) = self.replacement {
            file.persist(self.path.join(GROUP))
                .map_err(|e| error("Could not save updated worktree group", e.error))?;
        } else {
            conversation_history::remember_checkout(data, &self.path, dir, Some(name))?;
            archive_conversations(&workspace_sessions(data, &self.path)?)
                .map_err(|e| error("Could not archive worktree sessions", e))?;
            self.removed.forget()?;
        }
        Ok(())
    }
}

fn plan_groups(dir: &Path, positions: &[Option<usize>]) -> Result<Vec<GroupChange>, String> {
    let mut changes = Vec::new();
    let groups = match fs::read_dir(dir.join("groups")) {
        Ok(groups) => groups,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(changes),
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
        let mut removed = GroupManagement::load_from(dir, &path)?;
        let Some(kept) = removed.split_for_edit(positions)? else {
            continue;
        };
        let replacement = if kept.members.is_empty() {
            None
        } else {
            let mut temp = tempfile::NamedTempFile::new_in(&path)
                .map_err(|e| error("Could not prepare updated worktree group", e))?;
            serde_json::to_writer(temp.as_file_mut(), &kept)
                .map_err(|e| error("Could not encode updated worktree group", e))?;
            Some(temp)
        };
        changes.push(GroupChange {
            removed,
            path,
            replacement,
        });
    }
    Ok(changes)
}
