//! Removes Pi engine installs that ARMETIQ no longer runs. Windows won't let a running program's
//! file be opened for writing, so an install whose `pi.exe` can't be is kept until a later start.

use super::{current_executable, is_reparse_point};
use semver::Version;
use std::{fs, path::Path};

const RETIRED: &str = ".retired-";

/// Removes every engine install other than the current one, unless something still runs it.
pub fn remove_old_engines(app_data: &Path) {
    let Some(current) = current_executable(app_data)
        .ok()
        .flatten()
        .and_then(|exe| exe.parent().map(Path::to_path_buf))
    else {
        return;
    };
    let Ok(entries) = fs::read_dir(app_data) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        let Ok(metadata) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !metadata.is_dir() || is_reparse_point(&metadata) {
            continue;
        }
        if name.starts_with(RETIRED) {
            // Left over when a deletion was interrupted.
            let _ = fs::remove_dir_all(&path);
            continue;
        }
        let engine = name == "pi"
            || name
                .strip_prefix("pi-v")
                .is_some_and(|version| Version::parse(version).is_ok());
        if !engine || path == current || running(&path.join("pi.exe")) {
            continue;
        }
        let retired = app_data.join(format!("{RETIRED}{name}-{}", uuid::Uuid::new_v4().simple()));
        if fs::rename(&path, &retired).is_ok() {
            let _ = fs::remove_dir_all(&retired);
        }
    }
}

/// Whether a program may be running from `exe`. Opening without truncating leaves it unchanged.
fn running(exe: &Path) -> bool {
    match fs::OpenOptions::new().write(true).open(exe) {
        Ok(_) => false,
        Err(error) => error.kind() != std::io::ErrorKind::NotFound,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn install(app_data: &Path, name: &str, version: &str, exe: &[u8]) {
        let dir = app_data.join(name);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("pi.exe"), exe).unwrap();
        fs::write(
            dir.join("package.json"),
            format!(r#"{{"version":"{version}"}}"#),
        )
        .unwrap();
    }

    #[test]
    #[cfg(windows)]
    fn removes_old_engines_that_nothing_runs() {
        let data = tempfile::tempdir().unwrap();
        let app_data = data.path();
        let ping = fs::read(r"C:\Windows\System32\PING.EXE").unwrap();
        install(app_data, "pi", "0.0.1", b"");
        install(app_data, "pi-v0.0.2", "0.0.2", &ping);
        install(app_data, "pi-v0.0.3", "0.0.3", b"");
        fs::create_dir_all(app_data.join(".retired-pi-v0.0.0-x")).unwrap();
        fs::create_dir_all(app_data.join("pi-vnot-a-version")).unwrap();
        let mut running = std::process::Command::new(app_data.join("pi-v0.0.2").join("pi.exe"))
            .args(["-n", "30", "127.0.0.1"])
            .stdout(std::process::Stdio::null())
            .spawn()
            .unwrap();

        remove_old_engines(app_data);
        let mut left: Vec<_> = fs::read_dir(app_data)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        left.sort();
        let _ = running.kill();
        let _ = running.wait();
        assert_eq!(left, ["pi-v0.0.2", "pi-v0.0.3", "pi-vnot-a-version"]);
        assert!(app_data.join("pi-v0.0.2").join("package.json").is_file());

        remove_old_engines(app_data);
        assert!(!app_data.join("pi-v0.0.2").exists());
        assert!(app_data.join("pi-v0.0.3").join("pi.exe").is_file());
    }
}
