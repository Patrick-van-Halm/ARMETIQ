use super::*;
use crate::remote_folders::program;

fn wsl_server() -> Connection {
    let mut command = program("wsl.exe").unwrap();
    command.args([
        "--exec",
        "sh",
        "-c",
        r#"for pi in "$HOME"/.armetiq-server/pi-v*/pi; do exec env BUN_BE_BUN=1 "$pi" -e "$1"; done"#,
        "armetiq",
        LOADER,
    ]);
    Connection::start(command).unwrap()
}

fn shell(connection: &Connection, channel: &str, script: &str) -> Vec<String> {
    let info = connection.info();
    let output = connection
        .spawn(
            channel,
            &Process {
                command: "sh".into(),
                args: vec!["-c".into(), script.into(), "armetiq".into()],
                env: [
                    ("ENGINE", info.engine.as_str()),
                    ("BRIDGE", info.bridge.as_str()),
                    ("VAULT", info.vault.as_str()),
                    ("SOCKET", info.socket.as_str()),
                    ("TOKEN", info.token.as_str()),
                ]
                .map(|(name, value)| (name.into(), value.into()))
                .into(),
                ..Process::default()
            },
        )
        .unwrap();
    output
        .iter()
        .map_while(|event| match event {
            Event::Line(line) => Some(line),
            Event::Exit(_) => None,
        })
        .collect()
}

#[test]
#[ignore = "needs WSL with the ARMETIQ server bundle installed"]
fn runs_processes_and_the_engine_through_the_wsl_server() {
    let connection = wsl_server();

    let script = r#"read line; echo "got $line"; echo "bun=${BUN_BE_BUN-unset}"; exit 3"#;
    let shell = connection
        .spawn(
            "shell",
            &Process {
                command: "sh".into(),
                args: vec!["-c".into(), script.into()],
                ..Process::default()
            },
        )
        .unwrap();
    connection.send("shell", "hello").unwrap();
    let lines: Vec<_> = shell.iter().take(3).collect();
    assert!(matches!(&lines[0], Event::Line(line) if line == "got hello"));
    assert!(matches!(&lines[1], Event::Line(line) if line == "bun=unset"));
    assert!(matches!(lines[2], Event::Exit(Some(3))));

    assert!(
        connection
            .spawn(
                "missing",
                &Process {
                    command: "/nonexistent/armetiq".into(),
                    ..Process::default()
                }
            )
            .is_err()
    );

    let rpc = connection
        .spawn(
            "rpc/test",
            &Process {
                command: connection.info.engine.clone(),
                args: [
                    "--mode",
                    "rpc",
                    "--no-session",
                    "--no-extensions",
                    "--no-skills",
                ]
                .map(String::from)
                .into(),
                ..Process::default()
            },
        )
        .unwrap();
    connection
        .send("rpc/test", r#"{"id":"state","type":"get_state"}"#)
        .unwrap();
    let reply = rpc
        .iter()
        .find_map(|event| match event {
            Event::Line(line) => serde_json::from_str::<Value>(&line)
                .ok()
                .filter(|frame| frame["id"] == "state"),
            Event::Exit(_) => panic!("the engine exited"),
        })
        .unwrap();
    assert_eq!(reply["type"], "response");
    connection.kill("rpc/test").unwrap();
    assert!(rpc.iter().any(|event| matches!(event, Event::Exit(_))));
}

#[test]
#[ignore = "needs WSL with the ARMETIQ server bundle installed"]
fn tunnels_reach_only_allowed_windows_programs() {
    let connection = wsl_server();
    // sort.exe reads until its input ends, so this also checks that the end reaches Windows.
    let sort = Process {
        command: super::super::tunnel::resolve("sort")
            .unwrap()
            .to_string_lossy()
            .into_owned(),
        ..Process::default()
    };
    connection
        .allow_tunnel("mcp/sorter".into(), sort.clone())
        .unwrap();
    connection.allow_tunnel("vault".into(), sort).unwrap();

    let bridge = r#"printf 'b\na\n' | ARMETIQ_SERVER_SOCKET="$SOCKET" ARMETIQ_SERVER_TOKEN="$TOKEN" BUN_BE_BUN=1 "$ENGINE" "$BRIDGE" mcp "$1""#;
    let sorted = |channel, id: &str| shell(&connection, channel, &bridge.replace("$1", id));
    assert_eq!(sorted("mcp", "sorter"), ["a", "b"]);
    assert!(sorted("unknown", "other").is_empty());

    // The vault shim carries its own tunnel details, so it runs without them in its environment.
    let vault = shell(&connection, "vault", r#"printf 'z\ny\n' | "$VAULT""#);
    assert_eq!(vault, ["y", "z"]);

    let wrong_token = r#"printf 'b\na\n' | ARMETIQ_SERVER_SOCKET="$SOCKET" ARMETIQ_SERVER_TOKEN=0 BUN_BE_BUN=1 "$ENGINE" "$BRIDGE" mcp sorter"#;
    assert!(shell(&connection, "token", wrong_token).is_empty());

    connection.forget_tunnels(&["mcp/sorter".to_owned()]);
    assert!(sorted("forgotten", "sorter").is_empty());
}
