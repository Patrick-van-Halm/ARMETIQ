use super::{
    GitTarget, check_branch, check_ref_available, checkout_dir, git, line, require_clean,
    same_path, symbolic_ref_exists,
};

pub(crate) struct ManagedCheckout<'a> {
    pub target: &'a dyn GitTarget,
    pub source: &'a str,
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

    fn verify(
        &self,
        reference: &str,
        allow_removed: bool,
        clean: bool,
    ) -> Result<Option<Vec<u8>>, String> {
        let registrations = self.registrations()?;
        let mut found = false;
        // Porcelain entries are separated by an empty NUL-terminated field.
        let mut fields = registrations.split(|&byte| byte == 0);
        while let Some(path) = fields
            .next()
            .and_then(|field| field.strip_prefix(b"worktree "))
        {
            let owned = same_path(path, self.path.as_bytes());
            let mut branch_found = false;
            for field in fields.by_ref().take_while(|field| !field.is_empty()) {
                if field.strip_prefix(b"branch ") == Some(reference.as_bytes()) {
                    if !owned {
                        return Err("The branch is checked out in another worktree".into());
                    }
                    branch_found = true;
                }
                if owned && (field.starts_with(b"locked") || field.starts_with(b"prunable")) {
                    return Err(
                        "The registered worktree is locked or missing; left untouched".into(),
                    );
                }
            }
            if owned {
                if found || !branch_found {
                    return Err(
                        "The worktree registration or checked-out branch has changed".into(),
                    );
                }
                found = true;
            }
        }
        if !found {
            return if allow_removed && !self.target.path_exists(self.path)? {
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
        let head = git(
            self.target,
            self.path,
            &["symbolic-ref", "--no-recurse", "HEAD"],
        )?;
        if line(&head) != reference.as_bytes()
            || symbolic_ref_exists(self.target, self.path, reference)?
        {
            return Err("The checked-out branch has changed; left untouched".into());
        }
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
        if clean {
            require_clean(self.target, self.path)?;
        }
        Ok(Some(directory))
    }

    fn verify_again(&self, branch: &str, expected: &[u8]) -> Result<(), String> {
        if self
            .verify(&format!("refs/heads/{branch}"), false, true)?
            .as_deref()
            != Some(expected)
        {
            return Err("The worktree registration changed; left untouched".into());
        }
        Ok(())
    }

    fn rename(&self, old: &str, new: &str, expected: &[u8]) -> Result<(), String> {
        self.verify_again(old, expected)?;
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
            member
                .verify(&format!("refs/heads/{old}"), false, true)?
                .ok_or_else(|| "Worktree is missing".into())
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
                .verify_again(new, directory)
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
    branch: &str,
    mut before_remove: impl FnMut(usize) -> Result<(), String>,
) -> Result<(), String> {
    let mut ready = Vec::new();
    for (index, member) in members.iter().enumerate() {
        if let Some(directory) = member
            .verify(&format!("refs/heads/{branch}"), true, false)
            .map_err(|error| member.at(error))?
        {
            ready.push((index, member, directory));
        }
    }
    for (index, member, _) in &ready {
        before_remove(*index).map_err(|error| member.at(error))?;
    }
    for (_, member, directory) in &ready {
        member
            .verify_again(branch, directory)
            .map_err(|error| member.at(error))?;
    }
    for (_, member, directory) in ready {
        let result = (|| {
            member.verify_again(branch, &directory)?;
            // Never force and never delete a branch, even for an unpublished commit.
            git(
                member.target,
                member.source,
                &["worktree", "remove", "--", member.path],
            )?;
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
    Ok(())
}
