use std::path::Path;

use portable_pty::CommandBuilder;
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum Task {
    Script {
        name: String,
    },
    Command {
        executable: String,
        args: Vec<String>,
    },
}

impl Task {
    pub(super) fn command(&self, cwd: &Path) -> Result<CommandBuilder, String> {
        match self {
            Self::Script { name } => super::package_scripts::command(cwd, name),
            Self::Command { executable, args } => {
                let folder = cwd.to_str().ok_or("Invalid worktree path.")?;
                let expanded = executable.replace("{CWD}", folder);
                if expanded.trim().is_empty() || expanded.contains('\0') {
                    return Err("Enter a valid executable name or path.".into());
                }
                let path = Path::new(&expanded);
                let mut command = if path.is_relative() && path.components().count() > 1 {
                    CommandBuilder::new(cwd.join(path))
                } else {
                    CommandBuilder::new(path)
                };
                command.args(args.iter().map(|arg| arg.replace("{CWD}", folder)));
                command.cwd(cwd);
                Ok(command)
            }
        }
    }

    pub(super) fn label(&self) -> &'static str {
        match self {
            Self::Script { .. } => "Script",
            Self::Command { .. } => "Command",
        }
    }
}
