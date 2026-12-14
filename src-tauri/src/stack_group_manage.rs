use super::{
    GROUP, Group, Member, Runner, Stack, Target, Workspace, error, group_destination, is_stack,
    member_indices, same_host, same_path, snapshot, stack_git,
};
use crate::remote_server::{ssh_location, wsl_location};
use std::{
    fs,
    path::{Path, PathBuf},
};

pub(crate) struct GroupManagement {
    root: PathBuf,
    stack: Stack,
    group: Group,
    indices: Vec<usize>,
}

impl GroupManagement {
    pub(crate) fn load(workspace: &Workspace, root: &Path) -> Result<Self, String> {
        let groups = workspace.main_root.join("groups");
        let name = root
            .file_name()
            .and_then(|leaf| leaf.to_str())
            .filter(|_| root.parent() == Some(groups.as_path()))
            .ok_or("Select a worktree group from the current stack.")?;
        if [workspace.main_root.as_path(), &groups, root]
            .into_iter()
            .any(|dir| !fs::symlink_metadata(dir).is_ok_and(|meta| meta.is_dir()))
            || !fs::symlink_metadata(root.join(GROUP)).is_ok_and(|meta| meta.is_file())
        {
            return Err(
                "The stack worktree group is missing or is not a regular saved group.".into(),
            );
        }
        let (stack, group) = snapshot(root, &workspace.main_root)?;
        let group = group.ok_or("The main stack cannot be renamed or deleted as a worktree.")?;
        let indices = member_indices(&stack, &group.members)?;
        for (member, &index) in group.members.iter().zip(&indices) {
            let source = &stack.members[index];
            let expected = group_destination(&stack.id, name, index, source)?;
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

    pub(crate) fn branch(&self) -> &str {
        &self.group.branch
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
        &self,
        data: &Path,
        action: impl FnOnce(&[stack_git::ManagedCheckout<'_>]) -> Result<T, String>,
    ) -> Result<T, String> {
        let trust = data.join("ssh");
        let runners: Vec<_> = self
            .group
            .members
            .iter()
            .map(|member| Runner {
                target: &member.target,
                trust_dir: &trust,
            })
            .collect();
        let members: Vec<_> = self
            .group
            .members
            .iter()
            .zip(&self.indices)
            .zip(&runners)
            .map(|((member, &index), runner)| stack_git::ManagedCheckout {
                target: runner,
                source: &self.stack.members[index].path,
                path: &member.path,
                common: &member.common,
            })
            .collect();
        action(&members)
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
            members: self.group.members.clone(),
        };
        self.manage(data, |members| {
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

    pub(crate) fn remove(&self, data: &Path) -> Result<(), String> {
        self.manage(data, |members| {
            stack_git::remove_group(members, &self.group.branch)
        })?;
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
