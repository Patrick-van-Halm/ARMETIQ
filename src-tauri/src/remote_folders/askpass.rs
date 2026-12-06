//! ARMETIQ answers OpenSSH's password prompt itself (`SSH_ASKPASS`), so long-lived `ssh`
//! processes sign in with the saved password without it appearing in arguments or environment.

use std::{io::Write, process::Command};

const ACCOUNT_ENV: &str = "ARMETIQ_SSH_ASKPASS";

/// When `ssh` started ARMETIQ as its askpass program, answers the prompt and returns the exit code.
pub(crate) fn answer() -> Option<i32> {
    let account = std::env::var(ACCOUNT_ENV).ok()?;
    let prompt = std::env::args().nth(1).unwrap_or_default();
    Some(i32::from(!respond(&account, &prompt)))
}

fn respond(account: &str, prompt: &str) -> bool {
    // Only password prompts get the password: never host-key, passphrase or other questions.
    if !prompt.to_ascii_lowercase().contains("password") {
        return false;
    }
    let Ok(password) = super::credentials::load(account) else {
        return false;
    };
    let mut out = std::io::stdout().lock();
    writeln!(out, "{password}")
        .and_then(|()| out.flush())
        .is_ok()
}

/// Makes `ssh` ask ARMETIQ for the password saved for `account`.
pub(super) fn configure(command: &mut Command, account: &str) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|_| "Could not prepare SSH password sign-in.")?;
    command
        .env("SSH_ASKPASS", exe)
        .env("SSH_ASKPASS_REQUIRE", "force")
        .env("DISPLAY", "armetiq:0")
        .env(ACCOUNT_ENV, account);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn answers_only_password_prompts() {
        assert!(!respond(
            "nobody@[example.invalid]:22",
            "Are you sure you want to continue connecting (yes/no)?"
        ));
        assert!(!respond(
            "nobody@[example.invalid]:22",
            "Enter passphrase for key 'id_ed25519':"
        ));
    }
}
