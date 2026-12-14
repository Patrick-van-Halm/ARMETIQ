use std::{
    fs,
    path::{Path, PathBuf},
};

use super::{Member, error, resolve, virtual_member_root};
use crate::stack_target::{Runner, Target};

pub(crate) fn project_skill_paths(
    member: &Member,
    trust: &Path,
) -> Result<Vec<(PathBuf, &'static str)>, String> {
    let member = resolve(member, trust)?;
    let root = virtual_member_root(&member.target, &member.path)?;
    let mut skills = Vec::new();
    for (dir, source) in crate::resource_discovery::PROJECT_SKILL_DIRS {
        if matches!(member.target, Target::Ssh { .. }) {
            let runner = Runner {
                target: &member.target,
                trust_dir: trust,
            };
            let script = r#"
                test ! -L "${1%/*}" && test ! -L "$1" && test -d "$1" || exit 0
                {
                    find -P "$1" -maxdepth 16 \( -type d \( -name '.*' -o -name node_modules \) ! -path "$1" -prune \) -o -type f -name SKILL.md -print0
                    if test "$1" = .pi/skills; then
                        find -P "$1" -maxdepth 1 -type f -name '*.md' ! -name '.*' ! -name SKILL.md -print0
                    fi
                } | head -z -n 256
            "#;
            let output = runner.run(Some(&member.path), &["sh", "-c", script, "sh", dir])?;
            if !output.status.success() {
                return Err("Could not scan repository skill files on the SSH host.".into());
            }
            for path in output
                .stdout
                .split(|byte| *byte == 0)
                .filter(|path| !path.is_empty())
            {
                let Ok(path) = std::str::from_utf8(path) else {
                    continue;
                };
                let path = Path::new(path);
                if path.starts_with(dir)
                    && path
                        .components()
                        .all(|part| matches!(part, std::path::Component::Normal(_)))
                {
                    skills.push((root.join(path), source));
                }
            }
        } else {
            let canonical = fs::canonicalize(&root)
                .map_err(|err| error("Could not open the repository skill folder", err))?;
            skills.extend(
                crate::resource_discovery::skill_files(&canonical, dir)
                    .into_iter()
                    .filter_map(|path| {
                        Some((root.join(path.strip_prefix(&canonical).ok()?), source))
                    }),
            );
        }
    }
    Ok(skills)
}
