use serde::Serialize;
use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::MutexGuard,
};
use tauri::{AppHandle, State};

use crate::{
    Host, HostState, conversation_history, desktop_preferences,
    remote_server::{ssh_location, wsl_location},
    run_blocking, session_pool,
    session_store::{app_data, archive_conversations, workspace_sessions, worktrees_directory},
    stack,
    workspace::{self, Workspace},
};

const BUSY: &str = "Wait for the worktree operation to finish and try again.";

#[derive(PartialEq, Eq)]
enum CheckoutPath {
    Local(PathBuf),
    Wsl(String, PathBuf),
    Ssh(String, PathBuf),
}

impl CheckoutPath {
    fn new(path: &Path) -> Self {
        if let Some((account, path)) = ssh_location(path)
            && let Some((_, server)) = account.rsplit_once('@')
        {
            return Self::Ssh(server.to_ascii_lowercase(), path.into());
        }
        if let Some((distro, path)) = wsl_location(path) {
            return Self::Wsl(distro.to_ascii_lowercase(), path.into());
        }
        if cfg!(windows)
            && let Some(path) = path.to_str()
        {
            let path = path.replace('\\', "/").to_ascii_lowercase();
            let path = if let Some(unc) = path.strip_prefix("//?/unc/") {
                format!("//{unc}")
            } else {
                path.strip_prefix("//?/").unwrap_or(&path).to_owned()
            };
            return Self::Local(path.into());
        }
        Self::Local(path.to_owned())
    }

    fn includes(&self, candidate: &Self) -> bool {
        match (self, candidate) {
            (Self::Local(root), Self::Local(path)) => path.starts_with(root),
            (Self::Wsl(host, root), Self::Wsl(other, path))
            | (Self::Ssh(host, root), Self::Ssh(other, path)) => {
                host == other && path.starts_with(root)
            }
            _ => false,
        }
    }
}

pub(crate) struct RemovalScope {
    main: CheckoutPath,
    checkouts: Vec<CheckoutPath>,
}

impl RemovalScope {
    pub(crate) fn new(main: &Path, root: &Path, members: &[PathBuf]) -> Self {
        Self {
            main: CheckoutPath::new(main),
            checkouts: std::iter::once(root)
                .chain(members.iter().map(PathBuf::as_path))
                .map(CheckoutPath::new)
                .collect(),
        }
    }

    pub(crate) fn includes_root(&self, path: &Path) -> bool {
        if path.as_os_str().is_empty() {
            return false;
        }
        let path = CheckoutPath::new(path);
        self.checkouts.iter().any(|root| root.includes(&path))
    }

    pub(crate) fn includes_checkout(
        &self,
        data: &Path,
        root: &Path,
        main: &Path,
    ) -> Result<bool, String> {
        if self.includes_root(root) {
            return Ok(true);
        }
        if crate::stack::is_stack(data, main) {
            return Ok(crate::stack::checkout_member_roots(root, main)?
                .iter()
                .any(|member| self.includes_root(member)));
        }
        Ok(false)
    }

    pub(crate) fn includes_workspace(&self, workspace: &Workspace) -> bool {
        self.includes_root(&workspace.root)
            || self.includes_root(&workspace.selected_path)
            || workspace
                .stack_members
                .iter()
                .any(|member| self.includes_root(&member.root))
    }

    fn overlaps(&self, other: &Self) -> bool {
        self.checkouts.iter().any(|root| {
            other
                .checkouts
                .iter()
                .any(|other| root.includes(other) || other.includes(root))
        })
    }
}

impl HostState {
    fn require_no_reservation(
        &self,
        conflicts: impl Fn(&RemovalScope) -> bool,
    ) -> Result<(), String> {
        if self.checkout_reservations.values().any(conflicts) {
            return Err(BUSY.into());
        }
        Ok(())
    }

    pub(crate) fn require_checkout_available(&self, root: &Path) -> Result<(), String> {
        self.require_no_reservation(|scope| scope.includes_root(root))
    }

    pub(crate) fn require_workspace_available(&self, workspace: &Workspace) -> Result<(), String> {
        self.require_no_reservation(|scope| scope.includes_workspace(workspace))
    }

    pub(crate) fn require_scope_available(&self, scope: &RemovalScope) -> Result<(), String> {
        self.require_no_reservation(|active| active.overlaps(scope))
    }

    // Creation can reuse a removed path and stack edits can rewrite its member mapping.
    pub(crate) fn require_worktree_layout_available(&self, main: &Path) -> Result<(), String> {
        let main = CheckoutPath::new(main);
        self.require_no_reservation(|scope| scope.main == main)
    }
}

/// The host lock serializes validation and insertion, not Git, hooks, or history I/O.
/// Own the reservation on the blocking worker so cancelling the invoke cannot release it early.
pub(crate) struct CheckoutReservation {
    host: Host,
    root: PathBuf,
}

impl CheckoutReservation {
    pub(crate) fn acquire(
        host: &Host,
        mut state: MutexGuard<'_, HostState>,
        root: &Path,
        scope: RemovalScope,
    ) -> Result<Self, String> {
        state.require_scope_available(&scope)?;
        let root = root.to_owned();
        state.checkout_reservations.insert(root.clone(), scope);
        drop(state);
        Ok(Self {
            host: host.clone(),
            root,
        })
    }
}

impl Drop for CheckoutReservation {
    fn drop(&mut self) {
        let mut state = self
            .host
            .0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        state.checkout_reservations.remove(&self.root);
    }
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub(crate) enum WorktreeRemovalOutcome {
    Removed { warning: Option<String> },
    NeedsForce { message: String },
}

#[tauri::command]
pub(crate) async fn remove_worktree(
    app: AppHandle,
    host: State<'_, Host>,
    root: PathBuf,
    cleanup: bool,
    expected_branch: Option<String>,
    clear_conversations: bool,
    force: bool,
) -> Result<WorktreeRemovalOutcome, String> {
    let host = host.inner().clone();
    let data = app_data(&app)?;
    run_blocking(move || {
        let projects = desktop_preferences::worktree_projects(app)?;
        let mut state = host.lock()?;
        let workspace = state.workspace()?.clone();
        state.require_checkout_available(&root)?;
        let group = if workspace.stack_name.is_some() {
            if cleanup {
                return Err("Cleanup is only available for missing single worktrees.".into());
            }
            let group = stack::GroupManagement::load(&workspace, &root)?;
            if expected_branch.as_deref() != Some(group.branch()) {
                return Err("The saved group branch has changed. Open Delete worktree again.".into());
            }
            Some(group)
        } else {
            None
        };
        let scope = match &group {
            Some(group) => group.removal_scope()?,
            None => RemovalScope::new(&workspace.main_root, &root, &[]),
        };
        state.require_scope_available(&scope)?;
        if scope.includes_workspace(&workspace) {
            return Err("Switch to Main or another checkout before deleting this worktree.".into());
        }
        for session in state.sessions.values() {
            if (scope.includes_root(&session.root) || stack::is_stack(&data, &session.main_root))
                && session.process.is_open()?
                && scope.includes_checkout(&data, &session.root, &session.main_root)?
            {
                return Err("This worktree still has an open Pi session. Close the blocking session and try again.".into());
            }
        }
        // The pre-started engine would block removal. Detach it atomically, then stop it unlocked.
        let spare = match &state.spare {
            Some(spare) if scope.includes_checkout(&data, spare.root(), spare.main_root())? => {
                state.spare.take()
            }
            _ => None,
        };
        let _reservation = CheckoutReservation::acquire(&host, state, &root, scope)?;
        session_pool::discard(spare);

        let conversations = workspace_sessions(&data, &root)?;
        if !clear_conversations {
            conversation_history::remember_checkout(
                &data,
                &root,
                &workspace.main_root,
                workspace.stack_name.as_deref(),
            )?;
        }
        let removal = if let Some(group) = group {
            group.remove(&data, &projects, force)?
        } else {
            let directory = worktrees_directory(&data, &workspace)?;
            let action = if cleanup {
                workspace::WorktreeAction::Cleanup
            } else {
                workspace::WorktreeAction::Delete
            };
            workspace::remove_worktree(
                &workspace,
                &directory,
                &root,
                action,
                expected_branch.as_deref(),
                force,
                &projects,
            )?
        };
        if let workspace::WorktreeRemoval::NeedsForce(message) = removal {
            return Ok(WorktreeRemovalOutcome::NeedsForce { message });
        }
        let closed: Vec<_> = host
            .lock()?
            .sessions
            .extract_if(|_, session| session.root == root)
            .collect();
        drop(closed);
        let (result, action) = if clear_conversations {
            (fs::remove_dir_all(&conversations), "deletion")
        } else {
            (archive_conversations(&conversations), "archiving")
        };
        let warning = match result {
            Ok(()) => None,
            Err(error) if clear_conversations && error.kind() == io::ErrorKind::NotFound => None,
            Err(error) => Some(format!(
                "Worktree removed, but conversation {action} did not finish at {}: {error}",
                conversations.display()
            )),
        };
        Ok(WorktreeRemovalOutcome::Removed { warning })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn removing_a_group_reserves_its_members_without_holding_the_host_lock() {
        let host = Host::default();
        let main = Path::new("stack");
        let group = main.join("groups/feature");
        let member = PathBuf::from(r"\\wsl.localhost\Ubuntu\repo\feature");
        let alias = Path::new(r"\\wsl$\ubuntu\repo\feature\nested");
        let other_checkout = Path::new(r"\\wsl$\ubuntu\repo\feature-other");
        let reserve = || {
            CheckoutReservation::acquire(
                &host,
                host.lock().unwrap(),
                &group,
                RemovalScope::new(main, &group, std::slice::from_ref(&member)),
            )
        };
        let reservation = reserve().unwrap();
        {
            let state = host
                .0
                .try_lock()
                .expect("removal held the global host lock");
            assert!(state.require_checkout_available(&group).is_err());
            assert!(state.require_checkout_available(alias).is_err());
            assert!(state.require_checkout_available(other_checkout).is_ok());
            assert!(state.require_checkout_available(main).is_ok());
            assert!(state.require_worktree_layout_available(main).is_err());
            let mut workspace =
                Workspace::project(main.into(), main.into(), main.into(), None, false);
            assert!(state.require_workspace_available(&workspace).is_ok());
            workspace.stack_members.push(crate::workspace::StackMember {
                label: "Member".into(),
                root: member.clone(),
                main_root: main.into(),
                path: "/repo/feature".into(),
                environment: "WSL".into(),
            });
            assert!(state.require_workspace_available(&workspace).is_err());
        }
        assert!(reserve().is_err());
        drop(reservation);
        assert!(
            host.lock()
                .unwrap()
                .require_checkout_available(alias)
                .is_ok()
        );
        let failed_removal = || -> Result<(), &str> {
            let _reservation = reserve().expect("can retry the removal");
            Err("before-remove hook failed")
        };
        assert!(failed_removal().is_err());
        assert!(reserve().is_ok());
    }
}
