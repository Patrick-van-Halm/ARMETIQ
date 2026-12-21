use std::process::Output;

#[path = "stack_git_manage.rs"]
mod manage;

pub(super) use manage::{ManagedCheckout, remove_group, rename_group};

pub struct Creation<'a> {
    pub target: &'a dyn GitTarget,
    pub source: &'a str,
    pub destination: &'a str,
    pub base: &'a str,
}

pub trait GitTarget {
    fn git(&self, cwd: &str, args: &[&str]) -> Result<Output, String>;

    /// Check on this target, including dangling symlinks. Do not treat access errors as absence.
    fn path_exists(&self, path: &str) -> Result<bool, String>;
}

struct Member<'a> {
    target: &'a dyn GitTarget,
    source: &'a str,
    destination: &'a str,
    common_dir: Vec<u8>,
    commit: String,
}

pub fn create_group(
    targets: &[Creation<'_>],
    branch: &str,
    publish: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    let reference = format!("refs/heads/{branch}");
    let mut members: Vec<Member<'_>> = Vec::with_capacity(targets.len());
    for &Creation {
        target,
        source,
        destination,
        base,
    } in targets
    {
        let member = preflight(target, source, destination, base, branch, &reference)
            .map_err(|error| format!("Preflight {source:?} → {destination:?}: {error}"))?;
        for prior in &members {
            if std::ptr::eq(target, prior.target)
                && (member.common_dir == prior.common_dir
                    || same_path(destination.as_bytes(), prior.destination.as_bytes()))
            {
                return Err(format!(
                    "Duplicate repository or destination: {source:?} → {destination:?}"
                ));
            }
        }
        members.push(member);
    }

    let mut completed = Vec::new();
    for member in &members {
        // Git also accepts existing empty directories; recheck just before letting it write.
        let ready = verify_source(member).and_then(|()| check_available(member, &reference));
        let error = match ready {
            Err(error) => format!(
                "Could not create {:?} ({reference}): {error}",
                member.destination
            ),
            Ok(()) => match add_worktree(member, branch, &reference) {
                Ok(git_dir) => {
                    completed.push((member, git_dir));
                    continue;
                }
                Err(error) => format!(
                    "Could not confirm creation of {:?} ({reference}): {error}. The failed member was not cleaned up; inspect its destination and ref before retrying.",
                    member.destination
                ),
            },
        };
        return Err(rollback_group(error, completed, &reference));
    }
    publish().map_err(|error| rollback_group(error, completed, &reference))
}

fn rollback_group(
    error: String,
    completed: Vec<(&Member<'_>, Vec<u8>)>,
    reference: &str,
) -> String {
    let mut report = vec![error];
    for (prior, git_dir) in completed.into_iter().rev() {
        if let Err(error) = rollback(prior, &git_dir, reference) {
            report.push(format!(
                "Rollback of {:?} ({reference}): {error}",
                prior.destination
            ));
        }
    }
    report.join("\n")
}

fn preflight<'a>(
    target: &'a dyn GitTarget,
    source: &'a str,
    destination: &'a str,
    base: &str,
    branch: &str,
    reference: &str,
) -> Result<Member<'a>, String> {
    if !destination.starts_with('/') && !windows_path(destination.as_bytes()) {
        return Err("Worktree destination must be absolute".into());
    }
    check_branch(target, source, branch)?;
    let common_dir = checkout_dir(target, source, "--git-common-dir")?;
    let base = if base.is_empty() { "HEAD" } else { base };
    let object = format!("{base}^{{commit}}");
    let args = [
        "-c",
        "core.warnAmbiguousRefs=true",
        "rev-parse",
        "--verify",
        "--end-of-options",
        &object,
    ];
    let resolved = target.git(source, &args)?;
    if !resolved.status.success() {
        return Err(format!(
            "Could not resolve base {base:?} to a commit: {}",
            git_error(&args[2..], &resolved)
        ));
    }
    if String::from_utf8_lossy(&resolved.stderr).contains(" is ambiguous.") {
        return Err(format!(
            "Base {base:?} is ambiguous. Use a full ref such as refs/heads/{base}, or a commit ID."
        ));
    }
    let commit = line(&resolved.stdout);
    if !matches!(commit.len(), 40 | 64) || !commit.iter().all(u8::is_ascii_hexdigit) {
        return Err("Git did not return a base commit object ID".into());
    }
    let member = Member {
        target,
        source,
        destination,
        common_dir,
        commit: String::from_utf8_lossy(commit).into_owned(),
    };
    check_available(&member, reference)?;
    Ok(member)
}

fn check_branch(target: &dyn GitTarget, cwd: &str, branch: &str) -> Result<(), String> {
    let checked = git(target, cwd, &["check-ref-format", "--branch", branch])?;
    if line(&checked) != branch.as_bytes() {
        return Err("Enter a branch name, not a Git shortcut".into());
    }
    Ok(())
}

fn verify_source(member: &Member<'_>) -> Result<(), String> {
    if checkout_dir(member.target, member.source, "--git-common-dir")? != member.common_dir {
        return Err("Source repository changed".into());
    }
    Ok(())
}

fn checkout_dir(target: &dyn GitTarget, cwd: &str, kind: &str) -> Result<Vec<u8>, String> {
    let info = git(
        target,
        cwd,
        &[
            "rev-parse",
            "--is-inside-work-tree",
            "--show-prefix",
            "--path-format=absolute",
            kind,
        ],
    )?;
    // Git emits LF even on Windows; keep all bytes of the path itself.
    line(&info)
        .strip_prefix(b"true\n\n")
        .filter(|path| !path.is_empty())
        .map(<[u8]>::to_vec)
        .ok_or_else(|| format!("{cwd:?} is not a Git checkout root"))
}

fn check_available(member: &Member<'_>, reference: &str) -> Result<(), String> {
    let Member {
        target,
        source,
        destination,
        ..
    } = *member;
    if target.path_exists(destination)? {
        return Err(format!("Destination {destination:?} already exists"));
    }
    let worktrees = worktrees(member)?;
    for field in worktrees.split(|&byte| byte == 0) {
        if field
            .strip_prefix(b"worktree ")
            .is_some_and(|path| same_path(path, destination.as_bytes()))
        {
            return Err(format!(
                "Destination {destination:?} is already registered as a worktree"
            ));
        }
    }
    check_ref_available(target, source, reference, &worktrees)
}

fn check_ref_available(
    target: &dyn GitTarget,
    source: &str,
    reference: &str,
    worktrees: &[u8],
) -> Result<(), String> {
    let refs = git(
        target,
        source,
        &["for-each-ref", "--format=%(refname)", "refs/heads/"],
    )?;
    if refs
        .split(|&byte| byte == b'\n')
        .chain(
            worktrees
                .split(|&byte| byte == 0)
                .filter_map(|field| field.strip_prefix(b"branch ")),
        )
        .any(|other| ref_conflicts(other, reference))
        || quiet_match(
            target,
            source,
            &["show-ref", "--verify", "--quiet", reference],
        )?
        || symbolic_ref_exists(target, source, reference)?
    {
        return Err(format!(
            "Branch ref {reference} conflicts with an existing ref or checkout"
        ));
    }
    Ok(())
}

fn ref_conflicts(other: &[u8], reference: &str) -> bool {
    let other = String::from_utf8_lossy(other).to_lowercase();
    let reference = reference.to_lowercase();
    other == reference
        || other
            .strip_prefix(&reference)
            .is_some_and(|suffix| suffix.starts_with('/'))
        || reference
            .strip_prefix(&other)
            .is_some_and(|suffix| suffix.starts_with('/'))
}

fn windows_path(path: &[u8]) -> bool {
    matches!(path, [drive, b':', b'/' | b'\\', ..] if drive.is_ascii_alphabetic())
        || path.starts_with(b"\\\\")
}

fn same_path(left: &[u8], right: &[u8]) -> bool {
    if windows_path(left) || windows_path(right) {
        let fold = |byte: &u8| {
            if *byte == b'\\' {
                b'/'
            } else {
                byte.to_ascii_lowercase()
            }
        };
        left.iter().map(fold).eq(right.iter().map(fold))
    } else {
        left == right
    }
}

fn add_worktree(member: &Member<'_>, branch: &str, reference: &str) -> Result<Vec<u8>, String> {
    git(
        member.target,
        member.source,
        &[
            "worktree",
            "add",
            "-b",
            branch,
            "--",
            member.destination,
            &member.commit,
        ],
    )?;
    verify_checkout(member, reference)
}

fn verify_checkout(member: &Member<'_>, reference: &str) -> Result<Vec<u8>, String> {
    let Member {
        target,
        destination,
        ..
    } = *member;
    let common_dir = checkout_dir(target, destination, "--git-common-dir")?;
    let git_dir = checkout_dir(target, destination, "--absolute-git-dir")?;
    if common_dir != member.common_dir || git_dir == common_dir {
        return Err("Destination is not a linked checkout of the source repository".into());
    }
    let head = git(
        target,
        destination,
        &["symbolic-ref", "--no-recurse", "HEAD"],
    )?;
    let commit = git(target, destination, &["rev-parse", "--verify", "HEAD"])?;
    if line(&head) != reference.as_bytes()
        || line(&commit) != member.commit.as_bytes()
        || symbolic_ref_exists(target, destination, reference)?
    {
        return Err("Worktree branch or commit differs from the expected checkout".into());
    }
    Ok(git_dir)
}

fn rollback(member: &Member<'_>, git_dir: &[u8], reference: &str) -> Result<(), String> {
    let Member {
        target,
        source,
        destination,
        ..
    } = *member;
    verify_source(member)?;
    if verify_checkout(member, reference)? != git_dir {
        return Err("Worktree registration changed; left untouched".into());
    }
    require_clean(target, destination)?;
    git(target, source, &["worktree", "remove", "--", destination])?;
    if target.path_exists(destination)? {
        return Err("Destination still exists after Git worktree removal; kept the ref".into());
    }
    remove_ref(member, reference)
        .map_err(|error| format!("Worktree removed; ref cleanup not confirmed: {error}"))
}

fn require_clean(target: &dyn GitTarget, destination: &str) -> Result<(), String> {
    if is_dirty(target, destination)? {
        return Err("Worktree has tracked, untracked, or ignored changes; left untouched".into());
    }
    Ok(())
}

fn is_dirty(target: &dyn GitTarget, destination: &str) -> Result<bool, String> {
    // Sparse or assume-unchanged entries can hide edits from Git status.
    let index = git(target, destination, &["ls-files", "-v", "-z"])?;
    if index
        .split(|&byte| byte == 0)
        .any(|entry| !entry.is_empty() && !entry.starts_with(b"H "))
    {
        return Err("Worktree index has entries that may hide changes; left untouched".into());
    }
    let status = git(
        target,
        destination,
        &[
            "--no-optional-locks",
            "-c",
            "core.fsmonitor=false",
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
            "--ignored",
            "--ignore-submodules=none",
        ],
    )?;
    Ok(!status.is_empty())
}

fn remove_ref(member: &Member<'_>, reference: &str) -> Result<(), String> {
    let Member { target, source, .. } = *member;
    verify_source(member)?;
    let worktrees = worktrees(member)?;
    let mut path = None;
    for field in worktrees.split(|&byte| byte == 0) {
        if field.is_empty() {
            path = None;
        } else if let Some(found) = field.strip_prefix(b"worktree ") {
            path = Some(found);
        } else if field
            .strip_prefix(b"branch ")
            .is_some_and(|branch| ref_conflicts(branch, reference))
        {
            return Err("Branch is used by another worktree".into());
        } else if field == b"detached" {
            // A rebase or bisect can still use a branch while HEAD is detached.
            let path = path
                .and_then(|path| std::str::from_utf8(path).ok())
                .ok_or("Cannot verify a detached worktree path")?;
            let dir = checkout_dir(target, path, "--absolute-git-dir")?;
            let dir =
                std::str::from_utf8(&dir).map_err(|_| "Cannot verify detached worktree state")?;
            for state in ["rebase-merge", "rebase-apply", "BISECT_START"] {
                if target.path_exists(&format!("{dir}/{state}"))? {
                    return Err(
                        "A detached worktree has an active rebase or bisect; kept the ref".into(),
                    );
                }
            }
        }
    }
    if symbolic_ref_exists(target, source, reference)? {
        return Err("Branch became a symbolic ref; left untouched".into());
    }
    // The expected OID prevents deleting a moved ref. Git does not atomically lock checkout use with ref deletion.
    git(
        target,
        source,
        &["update-ref", "--no-deref", "-d", reference, &member.commit],
    )?;
    Ok(())
}

fn worktrees(member: &Member<'_>) -> Result<Vec<u8>, String> {
    git(
        member.target,
        member.source,
        &["worktree", "list", "--porcelain", "-z"],
    )
}

fn symbolic_ref_exists(target: &dyn GitTarget, cwd: &str, reference: &str) -> Result<bool, String> {
    quiet_match(
        target,
        cwd,
        &["symbolic-ref", "--quiet", "--no-recurse", reference],
    )
}

fn quiet_match(target: &dyn GitTarget, cwd: &str, args: &[&str]) -> Result<bool, String> {
    let output = target.git(cwd, args)?;
    match output.status.code() {
        Some(0) => Ok(true),
        Some(1) if output.stderr.is_empty() => Ok(false),
        _ => Err(git_error(args, &output)),
    }
}

fn git(target: &dyn GitTarget, cwd: &str, args: &[&str]) -> Result<Vec<u8>, String> {
    let output = target.git(cwd, args)?;
    if output.status.success() {
        Ok(output.stdout)
    } else {
        Err(git_error(args, &output))
    }
}

fn git_error(args: &[&str], output: &Output) -> String {
    let stderr = String::from_utf8_lossy(&output.stderr);
    format!(
        "git {} failed ({}): {}",
        args[0],
        output.status,
        stderr.trim()
    )
}

fn line(bytes: &[u8]) -> &[u8] {
    bytes.strip_suffix(b"\n").unwrap_or(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stack_target::{Runner, Target};

    #[test]
    fn failed_publication_rolls_back_only_unmodified_checkouts() {
        let fixture = tempfile::tempdir().unwrap();
        let temp = fixture.path();
        let runner = Runner {
            target: &Target::Local,
            trust_dir: temp,
        };
        let command = |cwd, args: &[&str]| {
            let output = runner.git(cwd, args).unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
        };
        let repos = [temp.join("api"), temp.join("web")];
        let destinations = [temp.join("api-feature"), temp.join("web-feature")];
        for repo in &repos {
            std::fs::create_dir(repo).unwrap();
            let path = repo.to_str().unwrap();
            command(path, &["init", "--quiet", "--template="]);
            command(
                path,
                &[
                    "-c",
                    "user.name=Fixture",
                    "-c",
                    "user.email=fixture@example.invalid",
                    "commit",
                    "--quiet",
                    "--allow-empty",
                    "-m",
                    "Fixture",
                ],
            );
        }
        let targets: Vec<_> = repos
            .iter()
            .zip(&destinations)
            .map(|(repo, output)| Creation {
                target: &runner,
                source: repo.to_str().unwrap(),
                destination: output.to_str().unwrap(),
                base: "",
            })
            .collect();
        let edited = destinations[1].join("untracked.txt");
        let result = create_group(&targets, "armetiq/feature", || {
            std::fs::write(&edited, b"keep this").unwrap();
            Err("Could not publish fixture group".into())
        })
        .unwrap_err();
        assert!(result.contains("Could not publish fixture group"));
        assert!(result.contains("untracked"));
        assert!(!destinations[0].exists());
        let first_ref = runner
            .git(
                repos[0].to_str().unwrap(),
                &[
                    "show-ref",
                    "--verify",
                    "--quiet",
                    "refs/heads/armetiq/feature",
                ],
            )
            .unwrap();
        assert_eq!(first_ref.status.code(), Some(1));
        assert_eq!(std::fs::read(edited).unwrap(), b"keep this");
        command(
            repos[1].to_str().unwrap(),
            &[
                "show-ref",
                "--verify",
                "--quiet",
                "refs/heads/armetiq/feature",
            ],
        );
    }
}
