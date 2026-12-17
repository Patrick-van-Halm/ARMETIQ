//! End-to-end SSH session test. It needs an SSH server whose account can install the ARMETIQ
//! server bundle (or already has it), the Pi engine installed in ARMETIQ's app data, and:
//! - `ARMETIQ_TEST_SSH`: `user@host:port`
//! - `ARMETIQ_TEST_SSH_KEY`: the private key file for that account
//! - `ARMETIQ_TEST_SSH_KNOWN_HOSTS`: a known_hosts file with the server's host key

use super::*;
use std::{
    fs, thread,
    time::{Duration, Instant},
};

const PROBE: &str = r#"
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { helper } from "./helper.js";

export default function () {
  const dir = process.env.ARMETIQ_SESSION_DIR;
  const read = (path) => {
    try {
      return readFileSync(path, "utf8").trim();
    } catch {
      return "missing";
    }
  };
  const skill = join(dirname(process.env.ARMETIQ_PROBE_SKILL), "notes.txt");
  const found = [helper, read(process.env.ARMETIQ_PROBE_SETTING), read(skill), read(join(dir, "history.txt"))];
  writeFileSync(join(dir, "probe.txt"), found.join("|"));
  let seen, seenLimits;
  setInterval(() => {
    const speed = read(process.env.ARMETIQ_SPEED_FILE);
    if (speed !== seen) writeFileSync(join(dir, "speed-seen.txt"), (seen = speed));
    const limits = read(process.env.ARMETIQ_CONTEXT_LIMITS);
    if (limits !== seenLimits) writeFileSync(join(dir, "limits-seen.txt"), (seenLimits = limits));
  }, 100);
}
"#;

fn wait_for(path: &Path, expected: &str) {
    let deadline = Instant::now() + Duration::from_secs(30);
    let mut last = String::new();
    while Instant::now() < deadline {
        last = fs::read_to_string(path).unwrap_or_default();
        if last == expected {
            return;
        }
        thread::sleep(Duration::from_millis(100));
    }
    panic!("{} is {last:?}, not {expected:?}", path.display());
}

fn setting(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("set {name}; see the module comment"))
}

fn check_context_updates(data: &Path, session: &Path) {
    let seen = session.join("limits-seen.txt");
    wait_for(&seen, "[]");
    let mut limits = crate::context_limits::Limits::load(data).unwrap();
    limits
        .set("test".into(), "fixture".into(), Some(64_000), 128_000)
        .unwrap();
    limits.sync().unwrap();
    wait_for(
        &seen,
        r#"[{"provider":"test","id":"fixture","tokens":64000}]"#,
    );
    limits
        .set("test".into(), "fixture".into(), None, 128_000)
        .unwrap();
    limits.sync().unwrap();
    wait_for(&seen, "[]");
}

#[test]
#[ignore = "needs an SSH server; see the module comment"]
fn runs_an_ssh_session_with_copied_files_and_a_mirrored_session_folder() {
    let spec = setting("ARMETIQ_TEST_SSH");
    let (user, address) = spec.split_once('@').unwrap();
    let (host, port) = address.rsplit_once(':').unwrap();
    let target = Target::Ssh {
        host: host.into(),
        port: port.parse().unwrap(),
        user: user.into(),
        key: Some(setting("ARMETIQ_TEST_SSH_KEY").into()),
        stored_password: false,
    };

    // A stand-in app data folder: the installed engine version and the server's host key.
    let installed = PathBuf::from(setting("APPDATA")).join("app.armetiq.desktop");
    let version = crate::installer::installed_version(&installed)
        .unwrap()
        .expect("the Pi engine is installed")
        .to_string();
    let data = tempfile::tempdir().unwrap();
    let engine = data.path().join(format!("pi-v{version}"));
    fs::create_dir_all(&engine).unwrap();
    fs::write(engine.join("pi.exe"), "").unwrap();
    fs::write(
        engine.join("package.json"),
        format!(r#"{{"version":"{version}"}}"#),
    )
    .unwrap();
    fs::create_dir(data.path().join("ssh")).unwrap();
    fs::copy(
        setting("ARMETIQ_TEST_SSH_KNOWN_HOSTS"),
        data.path().join("ssh").join("armetiq_known_hosts"),
    )
    .unwrap();

    let scratch = tempfile::tempdir().unwrap();
    fs::write(
        scratch.path().join("helper.js"),
        "export const helper = \"imported\";\n",
    )
    .unwrap();
    fs::write(scratch.path().join("probe.js"), PROBE).unwrap();
    let skill = data.path().join("skills").join("probe");
    fs::create_dir_all(&skill).unwrap();
    fs::write(
        skill.join("SKILL.md"),
        "---\nname: probe\ndescription: Test skill.\n---\nProbe.\n",
    )
    .unwrap();
    fs::write(skill.join("notes.txt"), "skill folder").unwrap();
    let probe_setting = data.path().join("setting.txt");
    fs::write(&probe_setting, "from windows").unwrap();
    let id = uuid::Uuid::new_v4().to_string();
    let session = data.path().join("sessions").join("checkout").join(&id);
    fs::create_dir_all(&session).unwrap();
    fs::write(session.join("history.txt"), "earlier").unwrap();
    let speed = session.join("model-speed.json");
    fs::write(&speed, "first").unwrap();

    let mut command = Command::new("pi");
    command
        .args(["--mode", "rpc", "--no-extensions", "--no-skills"])
        .arg("--session-dir")
        .arg(&session)
        .arg("-e")
        .arg(scratch.path().join("probe.js"))
        .arg("--skill")
        .arg(skill.join("SKILL.md"))
        .env("ARMETIQ_SESSION_DIR", &session)
        .env("ARMETIQ_SPEED_FILE", &speed)
        .env(
            "ARMETIQ_CONTEXT_LIMITS",
            crate::context_limits::path(data.path()),
        )
        .env("ARMETIQ_PROBE_SETTING", &probe_setting)
        .env("ARMETIQ_PROBE_SKILL", skill.join("SKILL.md"));
    let (mut child, stdin, mut stdout) = spawn_remote(
        data.path(),
        &command,
        &target,
        "/tmp".into(),
        scratch.path(),
    )
    .unwrap();
    let reader = thread::spawn(move || io::copy(&mut stdout, &mut io::sink()));

    wait_for(
        &session.join("probe.txt"),
        "imported|from windows|skill folder|earlier",
    );
    wait_for(&session.join("speed-seen.txt"), "first");
    fs::write(&speed, "second").unwrap();
    crate::remote_server::sync_session_file(&speed).unwrap();
    wait_for(&session.join("speed-seen.txt"), "second");
    fs::remove_file(&speed).unwrap();
    crate::remote_server::sync_session_file(&speed).unwrap();
    wait_for(&session.join("speed-seen.txt"), "missing");

    check_context_updates(data.path(), &session);

    drop(stdin);
    child.stop();
    reader.join().unwrap().unwrap();
    assert!(child.has_exited().unwrap());
    drop(child);

    // The remote copies of the session and of ARMETIQ's files are gone.
    let connection = connect(data.path(), &target).unwrap().connection.clone();
    let info = connection.info();
    let left = connection
        .output_line(
            "sh",
            &[
                "-c",
                r#"test -e "$1" && echo session; ls "$2" | grep -c '^scratch-'"#,
                "armetiq",
                &format!("{}/checkout", info.sessions),
                &info.files,
            ],
        )
        .unwrap();
    assert_eq!(left, "0");
}
