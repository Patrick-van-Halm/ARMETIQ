use super::{
    GROUP, Group, Member, Runner, Stack, Target, Workspace, error, group_destination, is_stack,
    member_indices, member_project_root, named_file_members, same_host, same_path, snapshot,
    stack_git, target_label, virtual_member_root,
};
use crate::{
    remote_server::{ssh_location, wsl_location},
    workspace::{StackMember, WorktreeRemoval},
    worktree_lifecycle::{Lifecycle, Projects},
};
use std::{
    fs,
    path::{Path, PathBuf},
};

pub(super) fn workspace_members(
    stack: &Stack,
    members: &[Member],
) -> Result<Vec<StackMember>, String> {
    let indices = member_indices(stack, members)?;
    named_file_members(members.to_vec())
        .into_iter()
        .zip(indices)
        .map(|((label, member), index)| {
            let source = &stack.members[index];
            Ok(StackMember {
                label,
                root: virtual_member_root(&member.target, &member.path)?,
                main_root: member_project_root(source)?,
                environment: target_label(&member.target),
                path: member.path,
            })
        })
        .collect()
}

pub(crate) struct GroupManagement {
    root: PathBuf,
    stack: Stack,
    group: Group,
    indices: Vec<usize>,
}

impl GroupManagement {
    pub(crate) fn load(workspace: &Workspace, root: &Path) -> Result<Self, String> {
        Self::load_from(&workspace.main_root, root)
    }

    pub(super) fn load_from(main: &Path, root: &Path) -> Result<Self, String> {
        let groups = main.join("groups");
        let name = root
            .file_name()
            .and_then(|leaf| leaf.to_str())
            .filter(|_| root.parent() == Some(groups.as_path()))
            .ok_or("Select a worktree group from the current stack.")?;
        if [main, &groups, root]
            .into_iter()
            .any(|dir| !fs::symlink_metadata(dir).is_ok_and(|meta| meta.is_dir()))
            || !fs::symlink_metadata(root.join(GROUP)).is_ok_and(|meta| meta.is_file())
        {
            return Err(
                "The stack worktree group is missing or is not a regular saved group.".into(),
            );
        }
        let (stack, group) = snapshot(root, main)?;
        let mut group =
            group.ok_or("The main stack cannot be renamed or deleted as a worktree.")?;
        let indices = member_indices(&stack, &group.members)?;
        if group.slots.is_empty() {
            group.slots.clone_from(&indices);
        }
        if group.slots.len() != indices.len() || group.slots.iter().any(|slot| *slot >= 20) {
            return Err("Invalid saved worktree folder positions.".into());
        }
        for ((member, &index), &slot) in group.members.iter().zip(&indices).zip(&group.slots) {
            let source = &stack.members[index];
            let expected = group_destination(&stack.id, name, slot, source)?;
            if !same_path(&member.target, &expected, &member.path)
                || same_path(&member.target, &source.path, &member.path)
            {
                return Err(format!(
                    "{} is not a checkout created for this group.",
                    member.path
                ));
            }
        }
        Ok(Self {
            root: root.into(),
            stack,
            group,
            indices,
        })
    }

    // Only the removed checkouts enter Git preflight. A surviving checkout keeps
    // its original folder slot even when its source moves in the stack.
    pub(super) fn split_for_edit(
        &mut self,
        positions: &[Option<usize>],
    ) -> Result<Option<Group>, String> {
        if self.indices.iter().any(|&index| index >= positions.len()) {
            return Err("Stack repositories changed during the edit.".into());
        }
        if self
            .indices
            .iter()
            .all(|&index| positions[index] == Some(index))
        {
            return Ok(None);
        }
        let mut kept = Group {
            branch: self.group.branch.clone(),
            members: Vec::new(),
            slots: Vec::new(),
        };
        let members = std::mem::take(&mut self.group.members);
        let indices = std::mem::take(&mut self.indices);
        for ((member, index), slot) in members
            .into_iter()
            .zip(indices)
            .zip(std::mem::take(&mut self.group.slots))
        {
            if positions[index].is_some() {
                kept.members.push(member);
                kept.slots.push(slot);
            } else {
                self.group.members.push(member);
                self.indices.push(index);
                self.group.slots.push(slot);
            }
        }
        Ok(Some(kept))
    }

    pub(super) fn member_roots(&self) -> Result<Vec<PathBuf>, String> {
        self.group
            .members
            .iter()
            .map(|member| virtual_member_root(&member.target, &member.path))
            .collect()
    }

    pub(crate) fn branch(&self) -> &str {
        &self.group.branch
    }

    pub(crate) fn removal_scope(&self) -> Result<crate::worktree_removal::RemovalScope, String> {
        let members = self.member_roots()?;
        let main = self
            .root
            .parent()
            .and_then(Path::parent)
            .ok_or("Invalid stack group path.")?;
        Ok(crate::worktree_removal::RemovalScope::new(
            main, &self.root, &members,
        ))
    }

    pub(crate) fn require_idle(&self, data: &Path, state: &crate::HostState) -> Result<(), String> {
        let active = state.workspace()?;
        if self.uses_checkout(data, &active.root, &active.main_root)? {
            return Err(
                "Switch away from the worktree group before changing its branch or deleting it."
                    .into(),
            );
        }
        for session in state.sessions.values() {
            if session.process.is_open()?
                && self.uses_checkout(data, &session.root, &session.main_root)?
            {
                return Err("A group checkout still has an open Pi session. Close the blocking session and try again.".into());
            }
        }
        if let Some(spare) = &state.spare {
            let root = spare.root();
            let main = root
                .parent()
                .filter(|dir| dir.file_name().is_some_and(|name| name == "groups"))
                .and_then(Path::parent)
                .unwrap_or(root);
            if self.uses_checkout(data, root, main)? {
                return Err("ARMETIQ is still closing a pre-started session in this group. Try again in a moment.".into());
            }
        }
        Ok(())
    }

    pub(crate) fn uses_checkout(
        &self,
        data: &Path,
        root: &Path,
        main: &Path,
    ) -> Result<bool, String> {
        if self.root == root
            || self
                .group
                .members
                .iter()
                .any(|member| member_matches_root(member, root))
        {
            return Ok(true);
        }
        if !is_stack(data, main) {
            return Ok(false);
        }
        let (stack, group) = snapshot(root, main)?;
        let members = group.map_or(stack.members, |group| group.members);
        Ok(self.group.members.iter().any(|member| {
            members.iter().any(|other| {
                same_host(&member.target, &other.target)
                    && same_path(&member.target, &member.path, &other.path)
            })
        }))
    }

    fn manage<T>(
        groups: &[&Self],
        data: &Path,
        action: impl FnOnce(
            &[stack_git::ManagedCheckout<'_>],
            &[(&Member, &Member, &str)],
        ) -> Result<T, String>,
    ) -> Result<T, String> {
        let trust = data.join("ssh");
        let entries: Vec<_> = groups
            .iter()
            .flat_map(|group| {
                group
                    .group
                    .members
                    .iter()
                    .zip(&group.indices)
                    .map(|(member, &index)| (member, &group.stack.members[index], group.branch()))
            })
            .collect();
        let runners: Vec<_> = entries
            .iter()
            .map(|(member, _, _)| Runner {
                target: &member.target,
                trust_dir: &trust,
            })
            .collect();
        let members: Vec<_> = entries
            .iter()
            .zip(&runners)
            .map(
                |((member, source, branch), runner)| stack_git::ManagedCheckout {
                    target: runner,
                    source: &source.path,
                    branch,
                    path: &member.path,
                    common: &member.common,
                },
            )
            .collect();
        action(&members, &entries)
    }

    pub(crate) fn rename(&self, data: &Path, expected: &str, new: &str) -> Result<String, String> {
        if expected != self.group.branch {
            return Err("The saved group branch has changed. Open Edit worktree again.".into());
        }
        let new = new.trim();
        if new.is_empty() || new.len() > 255 || new.chars().any(char::is_control) {
            return Err("Enter a branch name of at most 255 bytes, including the prefix.".into());
        }
        if new == self.group.branch {
            return Ok(new.into());
        }
        let group = Group {
            branch: new.into(),
            slots: self.group.slots.clone(),
            members: self.group.members.clone(),
        };
        Self::manage(&[self], data, |members, _| {
            stack_git::rename_group(members, expected, new, || {
                let mut temp = tempfile::NamedTempFile::new_in(&self.root)
                    .map_err(|e| error("Could not prepare updated worktree group", e))?;
                serde_json::to_writer(temp.as_file_mut(), &group)
                    .map_err(|e| error("Could not encode updated worktree group", e))?;
                temp.persist(self.root.join(GROUP))
                    .map_err(|e| error("Could not save updated worktree group", e))?;
                Ok(())
            })
        })?;
        Ok(new.into())
    }

    pub(crate) fn remove(
        &self,
        data: &Path,
        projects: &Projects,
        force: bool,
    ) -> Result<WorktreeRemoval, String> {
        let outcome = Self::remove_checkouts(&[self], data, projects, force)?;
        if matches!(&outcome, WorktreeRemoval::Removed) {
            self.forget()?;
        }
        Ok(outcome)
    }

    pub(super) fn remove_checkouts(
        groups: &[&Self],
        data: &Path,
        projects: &Projects,
        force: bool,
    ) -> Result<WorktreeRemoval, String> {
        let trust = data.join("ssh");
        Self::manage(groups, data, |members, entries| {
            stack_git::remove_group(members, force, |index| {
                let (member, source, _) = entries[index];
                let main = member_project_root(source)?;
                let root = virtual_member_root(&member.target, &member.path)?;
                let runner = Runner {
                    target: &member.target,
                    trust_dir: &trust,
                };
                Lifecycle::new(projects, &main, Some(&runner))
                    .before_remove(&root)
                    .map(drop)
            })
        })
    }

    pub(super) fn forget(&self) -> Result<(), String> {
        fs::remove_file(self.root.join(GROUP)).map_err(|e| {
            error(
                "Worktree folders removed, but the saved group could not be removed",
                e,
            )
        })?;
        let _ = fs::remove_dir(&self.root);
        Ok(())
    }
}

fn member_matches_root(member: &Member, root: &Path) -> bool {
    match &member.target {
        Target::Local => root
            .to_str()
            .is_some_and(|root| same_path(&member.target, root, &member.path)),
        Target::Wsl { distro } => wsl_location(root).is_some_and(|(other, path)| {
            distro.eq_ignore_ascii_case(&other) && member.path == path
        }),
        Target::Ssh { host, port, .. } => ssh_location(root).is_some_and(|(account, path)| {
            account
                .rsplit_once('@')
                .is_some_and(|(_, server)| server.eq_ignore_ascii_case(&format!("{host}:{port}")))
                && member.path == path
        }),
    }
}
