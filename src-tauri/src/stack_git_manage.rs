use super::{
    GitTarget, check_branch, check_ref_available, checkout_dir, git, git_error, is_dirty, line,
    quiet_match, require_clean, same_path, symbolic_ref_exists,
};
use crate::workspace::{MISSING_WORKTREE_BRANCH, WorktreeRemoval};

struct VerifiedCheckout {
    directory: Vec<u8>,
    branch_risk: Option<&'static str>,
}

pub(crate) struct ManagedCheckout<'a> {
    pub target: &'a dyn GitTarget,
    pub source: &'a str,
    pub branch: &'a str,
    pub path: &'a str,
    pub common: &'a str,
}

impl ManagedCheckout<'_> {
    fn registrations(&self) -> Result<Vec<u8>, String> {
        let common = checkout_dir(self.target, self.source, "--git-common-dir")?;
        if !same_path(&common, self.common.as_bytes()) {
            return Err("The source no longer belongs to the saved repository".into());
        }
        git(
            self.target,
            self.source,
            &["worktree", "list", "--porcelain", "-z"],
        )
    }

    fn verify(&self, reference: &str, removal: bool) -> Result<Option<VerifiedCheckout>, String> {
        let registrations = self.registrations()?;
        let mut found = false;
        let mut reported_branch = false;
        let mut registered_head = None;
        let mut registered_detached = false;
        // Porcelain entries are separated by an empty NUL-terminated field.
        let mut fields = registrations.split(|&byte| byte == 0);
        while let Some(path) = fields
            .next()
            .and_then(|field| field.strip_prefix(b"worktree "))
        {
            let owned = same_path(path, self.path.as_bytes());
            for field in fields.by_ref().take_while(|field| !field.is_empty()) {
                if let Some(branch) = field.strip_prefix(b"branch ") {
                    if !owned && branch == reference.as_bytes() {
                        return Err("The branch is checked out in another worktree".into());
                    }
                    if owned {
                        if branch != reference.as_bytes() {
                            return Err(
                                "The worktree registration or checked-out branch has changed"
                                    .into(),
                            );
                        }
                        reported_branch = true;
                    }
                }
                if owned {
                    if field.starts_with(b"locked") || field.starts_with(b"prunable") {
                        return Err(
                            "The registered worktree is locked or missing; left untouched".into(),
                        );
                    }
                    if let Some(head) = field.strip_prefix(b"HEAD ") {
                        registered_head = Some(head);
                    }
                    registered_detached |= field == b"detached";
                }
            }
            if owned {
                if found || (!reported_branch && !removal) {
                    return Err(
                        "The worktree registration or checked-out branch has changed".into(),
                    );
                }
                found = true;
            }
        }
        if !found {
            return if removal && !self.target.path_exists(self.path)? {
                Ok(None)
            } else {
                Err("The saved path is not a registered worktree; left untouched".into())
            };
        }
        let common = checkout_dir(self.target, self.path, "--git-common-dir")?;
        let directory = checkout_dir(self.target, self.path, "--absolute-git-dir")?;
        if !same_path(&common, self.common.as_bytes()) || same_path(&directory, &common) {
            return Err("The saved path is not a linked checkout of the saved repository".into());
        }
        let args = ["symbolic-ref", "--quiet", "--no-recurse", "HEAD"];
        let head = self.target.git(self.path, &args)?;
        let detached = match head.status.code() {
            Some(0) if line(&head.stdout) == reference.as_bytes() => false,
            Some(0) => return Err("The checked-out branch has changed; left untouched".into()),
            Some(1) if removal && head.stderr.is_empty() && head.stdout.is_empty() => true,
            _ => return Err(git_error(&args, &head)),
        };
        if symbolic_ref_exists(self.target, self.path, reference)? {
            return Err("The checked-out branch has changed; left untouched".into());
        }
        let missing_branch = removal
            && !quiet_match(
                self.target,
                self.path,
                &["show-ref", "--verify", "--quiet", reference],
            )?;
        let branch_risk = if detached {
            let current = git(self.target, self.path, &["rev-parse", "--verify", "HEAD"])?;
            if !missing_branch
                || reported_branch
                || !registered_detached
                || registered_head != Some(line(&current))
            {
                return Err("The worktree registration or checked-out branch has changed".into());
            }
            Some(
                "The saved branch no longer exists and this worktree is detached. Create a branch to keep its commits and copy any files you want to keep before deleting it.",
            )
        } else if missing_branch {
            // Some Git versions omit the branch from a registration with an unborn HEAD.
            Some(MISSING_WORKTREE_BRANCH)
        } else if !reported_branch || registered_detached {
            return Err("The worktree registration or checked-out branch has changed".into());
        } else {
            None
        };
        let dir = std::str::from_utf8(&directory).map_err(|_| "Git directory is not UTF-8")?;
        for name in [
            "MERGE_HEAD",
            "CHERRY_PICK_HEAD",
            "REVERT_HEAD",
            "rebase-merge",
            "rebase-apply",
            "BISECT_START",
            "sequencer",
        ] {
            if self.target.path_exists(&format!("{dir}/{name}"))? {
                return Err("A Git operation is in progress; finish it before continuing".into());
            }
        }
        Ok(Some(VerifiedCheckout {
            directory,
            branch_risk,
        }))
    }

    fn verify_again(
        &self,
        reference: &str,
        expected: &[u8],
        removal: bool,
    ) -> Result<VerifiedCheckout, String> {
        self.verify(reference, removal)?
            .filter(|checkout| checkout.directory == expected)
            .ok_or_else(|| "The worktree registration changed; left untouched".into())
    }

    fn removal_risk(
        &self,
        reference: &str,
        expected: &[u8],
    ) -> Result<Option<&'static str>, String> {
        let checkout = self.verify_again(reference, expected, true)?;
        let dirty = is_dirty(self.target, self.path)?;
        Ok(checkout.branch_risk.or(dirty.then_some(
            "This worktree has tracked, untracked, or ignored changes. Commit or move them before deleting it.",
        )))
    }

    fn rename(&self, old: &str, new: &str, expected: &[u8]) -> Result<(), String> {
        self.verify_again(&format!("refs/heads/{old}"), expected, false)?;
        require_clean(self.target, self.path)?;
        check_ref_available(
            self.target,
            self.source,
            &format!("refs/heads/{new}"),
            &self.registrations()?,
        )?;
        git(self.target, self.path, &["branch", "-m", "--", old, new]).map_err(|error| {
            format!("The branch rename was not confirmed. Inspect this checkout before retrying: {error}")
        })?;
        Ok(())
    }

    fn at(&self, error: String) -> String {
        format!("{}: {error}", self.path)
    }
}

pub(crate) fn rename_group(
    members: &[ManagedCheckout<'_>],
    old: &str,
    new: &str,
    publish: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    let mut ready = Vec::new();
    for member in members {
        let directory = (|| {
            check_branch(member.target, member.source, new)?;
            check_ref_available(
                member.target,
                member.source,
                &format!("refs/heads/{new}"),
                &member.registrations()?,
            )?;
            let checkout = member
                .verify(&format!("refs/heads/{old}"), false)?
                .ok_or("Worktree is missing")?;
            require_clean(member.target, member.path)?;
            Ok(checkout.directory)
        })()
        .map_err(|error| member.at(error))?;
        ready.push((member, directory));
    }
    let mut renamed = Vec::new();
    let result = (|| {
        for (member, directory) in &ready {
            if let Err(error) = member.rename(old, new, directory) {
                return Err(member.at(error));
            }
            renamed.push((member, directory));
            member
                .verify_again(&format!("refs/heads/{new}"), directory, false)
                .and_then(|_| require_clean(member.target, member.path))
                .map_err(|error| member.at(error))?;
        }
        publish()
    })();
    result.map_err(|error| {
        let mut report = vec![error];
        for (member, directory) in renamed.into_iter().rev() {
            if let Err(error) = member.rename(new, old, directory) {
                report.push(format!(
                    "Could not restore the previous branch at {}: {error}",
                    member.path
                ));
            }
        }
        report.join("\n")
    })
}

pub(crate) fn remove_group(
    members: &[ManagedCheckout<'_>],
    force: bool,
    mut before_remove: impl FnMut(usize) -> Result<(), String>,
) -> Result<WorktreeRemoval, String> {
    let mut ready = Vec::new();
    for (index, member) in members.iter().enumerate() {
        let reference = format!("refs/heads/{}", member.branch);
        if let Some(checkout) = member
            .verify(&reference, true)
            .map_err(|error| member.at(error))?
        {
            ready.push((index, member, reference, checkout.directory));
        }
    }
    // As with single worktrees, an explicit retry does not rerun cleanup hooks.
    if !force {
        for (index, member, _, _) in &ready {
            before_remove(*index).map_err(|error| member.at(error))?;
        }
    }
    let mut risks = Vec::new();
    for (_, member, reference, directory) in &ready {
        if let Some(message) = member
            .removal_risk(reference, directory)
            .map_err(|error| member.at(error))?
        {
            risks.push(member.at(message.into()));
        }
    }
    if !force && !risks.is_empty() {
        return Ok(WorktreeRemoval::NeedsForce(risks.join("\n")));
    }
    for (_, member, reference, directory) in ready {
        let result = (|| {
            let risk = member.removal_risk(&reference, &directory)?;
            // Force only the affected checkout, never override locks or delete branch refs.
            let args = match (force, risk) {
                (true, Some(_)) => vec!["worktree", "remove", "--force", "--", member.path],
                (false, Some(message)) => return Err(message.into()),
                (_, None) => vec!["worktree", "remove", "--", member.path],
            };
            git(member.target, member.source, &args)?;
            if member.target.path_exists(member.path)? {
                return Err("The folder still exists after Git worktree removal".into());
            }
            Ok(())
        })();
        if let Err(error) = result {
            return Err(format!(
                "{}\nThe group remains saved. Some folders may already have been removed; no branches were deleted.",
                member.at(error)
            ));
        }
    }
    Ok(WorktreeRemoval::Removed)
}
