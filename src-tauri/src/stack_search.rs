use crate::{stack_git::GitTarget, stack_target::Runner};

const SEARCH_LIMIT: usize = 600_000;
const MAX_PATTERNS: usize = 24;
const PATTERN_BYTES: usize = 6_000;
const PER_FILE: &str = "--max-count=40";
// Generated, vendored and dependency trees would drown the contract scan.
const EXCLUDES: [&str; 9] = [
    ":(exclude,glob)**/node_modules/**",
    ":(exclude,glob)**/dist/**",
    ":(exclude,glob)**/build/**",
    ":(exclude,glob)**/target/**",
    ":(exclude,glob)**/vendor/**",
    ":(exclude,glob)**/.next/**",
    ":(exclude,glob)**/*.min.js",
    ":(exclude,glob)**/*.lock",
    ":(exclude,glob)**/package-lock.json",
];

fn valid(patterns: &[String]) -> bool {
    !patterns.is_empty()
        && patterns.len() <= MAX_PATTERNS
        && patterns.iter().map(String::len).sum::<usize>() <= PATTERN_BYTES
        && patterns
            .iter()
            .all(|p| !p.is_empty() && !p.starts_with('-') && !p.contains('\0'))
}

/// Matching lines as `path:line:text`, searched with `git grep` in the checkout on its own target.
pub fn search(
    runner: &Runner<'_>,
    checkout: &str,
    patterns: Option<Vec<String>>,
) -> Result<(String, bool), String> {
    let patterns = patterns
        .filter(|p| valid(p))
        .ok_or("Invalid search patterns.")?;
    let mut args = vec![
        "grep",
        "-n",
        "-I",
        "-E",
        "--no-color",
        "--full-name",
        "--untracked",
        PER_FILE,
    ];
    for pattern in &patterns {
        args.extend(["-e", pattern.as_str()]);
    }
    args.push("--");
    args.push(".");
    args.extend(EXCLUDES);
    let mut output = runner.git(checkout, &args)?;
    // Git before 2.38 rejects --max-count for grep with a usage error.
    if output.status.code() == Some(129) {
        args.retain(|arg| *arg != PER_FILE);
        output = runner.git(checkout, &args)?;
    }
    match output.status.code() {
        Some(0) => {}
        Some(1) => return Ok((String::new(), false)),
        _ => {
            let stderr = String::from_utf8_lossy(&output.stderr);
            let reason = stderr.lines().next().unwrap_or("unknown error");
            return Err(format!("git grep failed: {reason}"));
        }
    }
    let text = String::from_utf8_lossy(&output.stdout);
    if text.len() <= SEARCH_LIMIT {
        return Ok((text.into_owned(), false));
    }
    let cut = text[..SEARCH_LIMIT].rfind('\n').unwrap_or(0);
    Ok((format!("{}\n[Output truncated]", &text[..cut]), false))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_option_like_or_oversized_patterns() {
        assert!(valid(&["fetch\\(".into()]));
        assert!(!valid(&[]));
        assert!(!valid(&["--output=x".into()]));
        assert!(!valid(&vec!["a".into(); MAX_PATTERNS + 1]));
        assert!(!valid(&["x".repeat(PATTERN_BYTES + 1)]));
    }
}
