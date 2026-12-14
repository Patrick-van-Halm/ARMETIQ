use super::{engine, relay::MAX_UPLOAD, ssh_workspace, wsl_location};
use crate::{
    remote_folders::{TARGET_TIMEOUT, command_output, program},
    stack_target::Target,
};
use serde::Deserialize;
use std::{
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    process::Output,
};
use tauri::State;

#[tauri::command]
pub async fn prepare_dropped_mentions(
    host: State<'_, crate::Host>,
    root: PathBuf,
    paths: Vec<String>,
) -> Result<Vec<String>, String> {
    let stack = host
        .lock()?
        .workspace()
        .ok()
        .filter(|workspace| workspace.root == root && workspace.stack_name.is_some())
        .cloned();
    crate::run_blocking(move || {
        if let Some(workspace) = stack {
            let members = crate::stack::member_roots(&workspace)?;
            return paths
                .iter()
                .map(|path| stack_mention(Path::new(path), &members))
                .collect();
        }
        prepare(&root, paths)
    })
    .await
}

fn stack_mention(path: &Path, members: &[(String, PathBuf)]) -> Result<String, String> {
    let mut matched = members.iter().filter_map(|(label, member)| {
        drop_relative(path, member).map(|relative| format!("{label}/{relative}"))
    });
    let outside = || format!("{} is outside the stack repositories.", path.display());
    let first = matched.next().ok_or_else(outside)?;
    if matched.next().is_some() {
        return Err(format!(
            "{} matches more than one stack repository.",
            path.display()
        ));
    }
    Ok(first)
}

fn drop_relative(path: &Path, root: &Path) -> Option<String> {
    if let Some((distro, base)) = wsl_location(root) {
        let (source, path) = wsl_location(path)?;
        return source
            .eq_ignore_ascii_case(&distro)
            .then(|| strip_drop_root(&path, &base, false))
            .flatten();
    }
    if let Some((account, base)) = ssh_workspace::ssh_location(root) {
        let (source, path) = ssh_workspace::ssh_location(path)?;
        return (source == account)
            .then(|| strip_drop_root(&path, &base, false))
            .flatten();
    }
    if !path.is_absolute() {
        return None;
    }
    strip_drop_root(
        &plain_drop_path(path),
        &plain_drop_path(root),
        cfg!(windows),
    )
}

fn plain_drop_path(path: &Path) -> String {
    let path = path.to_string_lossy().replace('\\', "/");
    if let Some(rest) = path.strip_prefix("//?/UNC/") {
        format!("//{rest}")
    } else {
        path.strip_prefix("//?/").unwrap_or(&path).to_owned()
    }
}

fn strip_drop_root(path: &str, root: &str, ignore_case: bool) -> Option<String> {
    let base = root.trim_end_matches('/');
    let prefix = path.get(..base.len())?;
    if prefix != base && !(ignore_case && prefix.eq_ignore_ascii_case(base)) {
        return None;
    }
    let rest = &path[base.len()..];
    let relative = if rest.is_empty() {
        rest
    } else {
        rest.strip_prefix('/')?
    };
    (!relative.split('/').any(|part| matches!(part, "." | ".."))).then(|| relative.to_owned())
}

fn prepare(root: &Path, paths: Vec<String>) -> Result<Vec<String>, String> {
    let wsl = wsl_location(root).map(|(distro, _)| Target::Wsl { distro });
    if wsl.is_none() && ssh_workspace::ssh_location(root).is_none() {
        return Ok(paths);
    }

    let batch = format!("drop-{}", uuid::Uuid::new_v4().simple());
    let mut connection = None;
    let mut upload = |path: &str| -> Result<String, String> {
        let path = Path::new(path);
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .filter(|_| path.is_absolute())
            .ok_or("The dropped item does not have an absolute file path.")?;
        let bytes = read_upload(path, name)?;
        let connection = match &mut connection {
            Some(connection) => connection,
            slot => slot.insert(if let Some(target) = &wsl {
                engine::connect(ssh_workspace::data()?, target)?
                    .connection
                    .clone()
            } else {
                ssh_workspace::connect(root)?.0
            }),
        };
        let relative = format!("{batch}/{}/{name}", uuid::Uuid::new_v4().simple());
        connection.put("files", &[(relative.clone(), bytes)])?;
        Ok(format!("{}/{relative}", connection.info().files))
    };
    let result = paths
        .iter()
        .map(|path| {
            if let Some(Target::Wsl { distro }) = &wsl {
                wsl_path(distro, path).or_else(|mapping_error| {
                    upload(path).map_err(|error| {
                        format!("{mapping_error} Temporary upload also failed: {error}")
                    })
                })
            } else {
                upload(path)
            }
        })
        .collect::<Result<Vec<_>, _>>();
    if result.is_err()
        && let Some(connection) = connection
    {
        let _ = connection.remove("files", &batch);
    }
    result
}

#[test]
fn stack_drop_resolves_only_one_member_on_the_same_wsl_distribution() {
    let path = Path::new(r"\\?\UNC\wsl$\UBUNTU\home\user\repo\guide.md");
    let mut members = vec![
        (
            "docs".into(),
            PathBuf::from(r"\\wsl.localhost\Ubuntu\home\user\repo"),
        ),
        (
            "other".into(),
            PathBuf::from(r"\\wsl.localhost\Debian\home\user\repo"),
        ),
    ];
    assert_eq!(stack_mention(path, &members).unwrap(), "docs/guide.md");
    assert!(
        stack_mention(
            Path::new(r"\\wsl$\Ubuntu\home\user\repo-old\guide.md"),
            &members
        )
        .is_err()
    );
    members.push((
        "nested".into(),
        PathBuf::from(r"\\wsl.localhost\Ubuntu\home\user"),
    ));
    assert!(stack_mention(path, &members).is_err());
}

fn read_upload(path: &Path, name: &str) -> Result<Vec<u8>, String> {
    let unreadable = |error| format!("Could not read {name} to upload it: {error}");
    let metadata = path.metadata().map_err(unreadable)?;
    if !metadata.is_file() {
        return Err(format!(
            "{name} is not a file. Drop files rather than folders to upload them."
        ));
    }
    let too_large = || {
        format!(
            "{name} exceeds the {} MiB remote upload limit.",
            MAX_UPLOAD / (1024 * 1024)
        )
    };
    if metadata.len() > MAX_UPLOAD {
        return Err(too_large());
    }
    let mut bytes = Vec::new();
    File::open(path)
        .and_then(|file| file.take(MAX_UPLOAD + 1).read_to_end(&mut bytes))
        .map_err(unreadable)?;
    if bytes.len() as u64 > MAX_UPLOAD {
        return Err(too_large());
    }
    Ok(bytes)
}

fn run_wsl(distro: &str, root: bool, args: &[&str]) -> Result<Output, String> {
    let mut command = program("wsl.exe")?;
    command.args(["--distribution", distro]);
    if root {
        command.args(["--user", "root"]);
    }
    command.arg("--exec").args(args);
    command_output(command, TARGET_TIMEOUT)
}

#[derive(Deserialize)]
struct DriveMounts {
    filesystems: Vec<DriveMount>,
}

#[derive(Deserialize)]
struct DriveMount {
    source: String,
    target: String,
}

fn windows_drive(path: &str) -> Option<(char, &str)> {
    let plain = path.strip_prefix(r"\\?\").unwrap_or(path);
    match plain.as_bytes() {
        [drive, b':', b'\\' | b'/', ..] if drive.is_ascii_alphabetic() => {
            Some((drive.to_ascii_uppercase() as char, &plain[3..]))
        }
        _ => None,
    }
}

fn wsl_path(distro: &str, path: &str) -> Result<String, String> {
    if let Some((owner, path)) = wsl_location(Path::new(path))
        && owner.eq_ignore_ascii_case(distro)
    {
        return Ok(path);
    }
    let (drive, tail) = windows_drive(path).ok_or_else(|| {
        format!("WSL cannot open {path} from {distro}. Drop it from a Windows drive or from the same WSL distribution.")
    })?;
    let tail = tail.replace('\\', "/");
    let source = format!("{drive}:");
    let mounts = run_wsl(
        distro,
        false,
        &[
            "findmnt",
            "--json",
            "--list",
            "--types",
            "9p,drvfs",
            "--output",
            "TARGET,SOURCE",
        ],
    )?;
    if !mounts.status.success() && (mounts.status.code() != Some(1) || !mounts.stderr.is_empty()) {
        return Err(format!("Could not check Windows drive mounts in {distro}."));
    }
    if mounts.status.success() {
        let mounts: DriveMounts = serde_json::from_slice(&mounts.stdout)
            .map_err(|_| format!("Could not read Windows drive mounts in {distro}."))?;
        let mut mounted = false;
        for mount in mounts.filesystems {
            if !mount
                .source
                .trim_end_matches('\\')
                .eq_ignore_ascii_case(&source)
            {
                continue;
            }
            mounted = true;
            let path = format!("{}/{tail}", mount.target.trim_end_matches('/'));
            if run_wsl(distro, false, &["test", "-e", &path])?
                .status
                .success()
            {
                return Ok(path);
            }
        }
        if mounted {
            return Err(format!(
                "Could not open {path} from {distro}. Check that the file is accessible in WSL."
            ));
        }
    }

    // Use a fresh directory so mounting never hides the contents of an existing path.
    let mount = run_wsl(
        distro,
        true,
        &[
            "sh",
            "-c",
            r#"dir=$(mktemp -d /run/armetiq-drive.XXXXXXXX) || exit 1
if mount -t drvfs "$1" "$dir"; then
    printf '%s\n' "$dir"
else
    rmdir "$dir"
    exit 1
fi"#,
            "armetiq",
            &format!("{drive}:"),
        ],
    )?;
    if !mount.status.success() {
        return Err(format!(
            "Could not mount Windows drive {drive}: in {distro}. Check that WSL can access the drive and try again."
        ));
    }
    let directory = String::from_utf8_lossy(&mount.stdout);
    let mapped = format!("{}/{tail}", directory.trim_end_matches(['\r', '\n']));
    if run_wsl(distro, false, &["test", "-e", &mapped])?
        .status
        .success()
    {
        Ok(mapped)
    } else {
        Err(format!(
            "Could not open {path} from {distro}. Check that the file is accessible in WSL."
        ))
    }
}
