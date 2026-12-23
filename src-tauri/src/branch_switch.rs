//! Lists and switches the open checkout's local branches from the header's branch menu.
use crate::{
    Host, HostState,
    branch_watch::CHANGED_EVENT,
    run_blocking, workspace,
    worktree_removal::{CheckoutReservation, RemovalScope},
};
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, State};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Branch {
    name: String,
    current: bool,
    /// Another worktree has this branch checked out, so Git refuses to switch to it here.
    elsewhere: Option<String>,
}

fn require_open(state: &HostState, root: &Path) -> Result<(), String> {
    state.require_checkout_available(root)?;
    let open = state.workspace()?;
    if open.root != root {
        return Err("The workspace has changed.".into());
    }
    if open.stack_name.is_some() {
        return Err("Switch branches in each repository of a stack instead.".into());
    }
    Ok(())
}

/// Local branches, most recently committed first.
fn local_branches(root: &Path) -> Result<Vec<Branch>, String> {
    let output = workspace::checked_git(
        root,
        &[
            "for-each-ref",
            "--sort=-committerdate",
            "--format=%(refname)%00%(HEAD)%00%(worktreepath)",
            "refs/heads",
        ],
    )?;
    let text = String::from_utf8(output.stdout).map_err(|_| "Git branch names are not UTF-8.")?;
    Ok(text
        .lines()
        .filter_map(|line| {
            let mut fields = line.split('\0');
            let name = fields.next()?.strip_prefix("refs/heads/")?.to_string();
            let current = fields.next() == Some("*");
            let path = fields.next().unwrap_or_default();
            Some(Branch {
                name,
                current,
                elsewhere: (!current && !path.is_empty()).then(|| path.to_string()),
            })
        })
        .collect())
}

/// Windows Git would rewrite a WSL checkout's files with Windows line endings and
/// drop executable bits, so a WSL folder switches with its own Git.
fn switch(root: &Path, branch: &str) -> Result<(), String> {
    let args = ["switch", "--no-guess", branch];
    let output = workspace::checkout_git(root, &args)?;
    if output.status.success() {
        return Ok(());
    }
    Err(switch_error(
        branch,
        &String::from_utf8_lossy(&output.stderr),
    ))
}

/// Turns Git's refusal into plain words; other errors keep Git's own message.
fn switch_error(branch: &str, stderr: &str) -> String {
    if stderr.contains("would be overwritten") {
        let files: Vec<_> = stderr
            .lines()
            .filter(|line| line.starts_with('\t'))
            .map(str::trim)
            .collect();
        let list = if files.is_empty() {
            String::new()
        } else {
            format!(" ({})", files.join(", "))
        };
        return format!(
            "Can't switch to {branch}: it would overwrite your uncommitted changes{list}. Commit or stash them first."
        );
    }
    format!("Could not switch to {branch}: {}", stderr.trim())
}

#[tauri::command]
pub async fn workspace_branches(
    host: State<'_, Host>,
    root: PathBuf,
) -> Result<Vec<Branch>, String> {
    require_open(&*host.lock()?, &root)?;
    run_blocking(move || local_branches(&root)).await
}

/// Switches the open checkout to an existing local branch. Git keeps uncommitted
/// changes that don't conflict and refuses otherwise, so nothing is lost.
#[tauri::command]
pub async fn switch_workspace_branch(
    app: AppHandle,
    host: State<'_, Host>,
    root: PathBuf,
    branch: String,
) -> Result<(), String> {
    require_open(&*host.lock()?, &root)?;
    let host = host.inner().clone();
    run_blocking(move || {
        // Only names Git listed reach the command line, so a name can't act as an option.
        let known = local_branches(&root)?;
        let target = known
            .iter()
            .find(|entry| entry.name == branch && !branch.starts_with('-'))
            .ok_or_else(|| format!("No local branch named {branch}."))?;
        if let Some(path) = &target.elsewhere {
            return Err(format!("{branch} is already checked out in {path}."));
        }
        let state = host.lock()?;
        require_open(&state, &root)?;
        let scope = RemovalScope::new(&state.workspace()?.main_root, &root, &[]);
        let _reservation = CheckoutReservation::acquire(&host, state, &root, scope)?;
        if !target.current {
            switch(&root, &branch)?;
        }
        if let Some(open) = host
            .lock()?
            .workspace
            .as_mut()
            .filter(|open| open.root == root)
        {
            open.branch = Some(branch);
        }
        // Remote folders have no HEAD watch, so announce the switch directly.
        let _ = app.emit(CHANGED_EVENT, &root);
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::switch_error;

    #[test]
    fn overwritten_changes_name_the_files_in_plain_words() {
        let stderr = "error: Your local changes to the following files would be overwritten by checkout:\n\ta.txt\n\tsrc/b.rs\nPlease commit your changes or stash them before you switch branches.\nAborting\n";
        assert_eq!(
            switch_error("feature/login", stderr),
            "Can't switch to feature/login: it would overwrite your uncommitted changes (a.txt, src/b.rs). Commit or stash them first."
        );
        assert_eq!(
            switch_error("x", "fatal: boom\n"),
            "Could not switch to x: fatal: boom"
        );
    }
}
