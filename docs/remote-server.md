# ARMETIQ server (WSL and SSH)

ARMETIQ opens WSL and SSH folders by running the Pi engine on the remote machine through the ARMETIQ server bundle. Windows stays the single source of credentials, skills and MCP configuration; the server relays them and stores no secrets.

## Bundle

- Location: `~/.armetiq-server/` on the remote machine.
- `pi-v<version>/pi`: the Linux Pi engine, pinned to the version the Windows ARMETIQ install runs. `remote_server::prepare` checks it on every connection and installs the matching release when the version differs. The remote machine downloads the archive itself; ARMETIQ supplies the URL, size and SHA-256 from the release's `SHA256SUMS`. After each check it removes other `pi-v*` folders unless a running process uses that binary (found through `/proc/*/exe`), and `.stage.*` folders older than a day left by killed installs. Clean-up is best effort and never fails a connection.
- The Pi binary is a Bun executable. With `BUN_BE_BUN=1` it runs `armetiq-server.js` and ARMETIQ's extensions, so the remote machine needs no Node.js.
- `agent/`: the engine's config directory (`PI_CODING_AGENT_DIR`). ARMETIQ fills it; the remote user's own `~/.pi/agent` is not used.
- `run/<server pid>/` (`0700`, removed when the server stops; folders of dead servers are removed at start): the tunnel socket `s`, `bridge.js`, the `vault` shim, and `files/` for files copied over SSH.
- `sessions/<checkout key>/<session id>/` (`0700`): SSH only. A copy of the session folder while its engine runs; removed when it stops.
- Requirements: x64 or ARM64 Linux, `sh`, `tar`, `curl` or `wget`, and `sha256sum` or `shasum`.

## Connection

One long-lived `wsl.exe --exec` or `ssh -T` process per target carries JSON-line frames over stdio (see the header of `armetiq-server.js`):

| Channel | Opened by | Purpose |
| --- | --- | --- |
| `rpc/<uuid>` | host (`spawn`) | Pi RPC for one session, as `runtime.rs` uses locally |
| `run/<n>` | host (`spawn`) | Short remote commands, such as `wslpath` and the engine check |
| `t/<n>` | remote program (tunnel) | Stdio of a Windows program the host allowed: `vault` or `mcp/<id>` |

A tunnel starts when a remote program runs `BUN_BE_BUN=1 <engine> <run>/bridge.js <kind> <id>` with `ARMETIQ_SERVER_SOCKET` and `ARMETIQ_SERVER_TOKEN` set. The bridge connects to the socket and sends the token; the server sends `{c, open: {kind, id}}`, and the host (`remote_server/tunnel.rs`) starts the Windows program registered for that key with `Connection::allow_tunnel`, or closes the tunnel when there is none. The socket is half-open, so a program that has finished sending still gets the answer. The token and socket are not in the server's environment, so commands the agent runs don't inherit them.

## Shared resources

- **Keys and sign-in (done).** A remote engine's `ARMETIQ_VAULT_EXE` is the `vault` shim. It tunnels each request to `armetiq.exe --armetiq-credential-vault` on Windows. The engine gets no credential folder; keys exist on the remote machine only in the engine's memory.
- **MCP (done for WSL).** ARMETIQ's `mcp.json` servers have a **Runs on** setting (`armetiqRunsOn`, which Pi ignores; missing means `local`):
  - **This PC** (`local`): in a remote session, the server's entry becomes a bridge command, and the Windows command starts when the engine connects. `${NAME}` in `env` reads the Windows environment and `~/` is the Windows home folder; a server with a `!command` value is skipped.
  - **Remote machine** (`remote`): the entry is passed to the remote engine unchanged, so its command must exist there.
  - Local sessions run every server on Windows, as before.
  - Imported servers from tools on this PC (Claude Code, Codex, Zed) run on this PC. A project's own imported servers run with the project on the remote machine. Pi reads the project's `.pi/mcp.json` itself.
  - HTTP servers are always reached from the machine the session runs on.
  - `external_mcp::apply` writes the list (`ARMETIQ_REMOTE_MCP`); `remote_server/mcp.rs` converts it at launch and passes it inline as `ARMETIQ_EXTERNAL_MCP_JSON`. Tunnels are forgotten when the session's engine stops.
- **Files: skills, settings and extensions.** WSL reads Windows files through its drive mount (`/mnt/c`). SSH copies them with the server's `put` request (`remote_server/relay.rs`):
  - The session's temporary folder (ARMETIQ's extensions and generated settings) is copied whole, so extensions can import each other, and removed when the engine stops.
  - Every other Windows path in the engine's arguments and settings is copied on first use and reused over the same connection while unchanged. A `SKILL.md` brings its folder. Copies over 32 MiB or 5,000 files are skipped. Missing paths get a remote path without a file.
  - Settings files are read when the engine starts, so changes apply to new sessions, as they do locally.
- **Sessions (SSH).** ARMETIQ copies the Windows session folder to `sessions/` before the engine starts. The server checks it every 0.4 s and sends changed files back (`{c, f: {path, offset, data}}`): files that only grew send just the new bytes. The final changes arrive before the exit. Windows stays the saved copy, so the sidebar, history and archive work unchanged. ARMETIQ's own writes to the session folder (the speed setting) are sent with `sync_session_file`.
- **Other sessions (SSH).** Only the current session is copied, so `read_session` asks Windows for a #mentioned one: the engine opens a `session/<id>` tunnel, and Windows Pi runs `session-source.js` on the Windows session folder with the same checks as a local read (same checkout, not archived, 64 MiB).

## Phases

1. **Pinned engine install (done).** `prepare_remote_server` Tauri command and `remote_server.rs`.
2. **Server and channels (done).** `armetiq-server.js` and `remote_server/connection.rs`: requests, process channels and an engine check in `prepare_remote_server`. SSH signs in with a key (a key on WSL or another share, such as a `~/.ssh` linked into WSL, is used through an owner-only copy in `<app data>/ssh/keys/`, because Windows OpenSSH ignores keys whose permissions it can't confirm; see `remote_folders/key_copy.rs`), or with the password saved in Windows Credential Manager: `ssh.exe` runs ARMETIQ as its `SSH_ASKPASS` program (`remote_folders/askpass.rs`), which answers only password prompts, so the password never appears in arguments or the environment.
3. **Remote sessions (done for WSL).** A WSL workspace's root is its Windows path (`\\wsl.localhost\<distro>\...`), so the file tree, Git panel (`safe.directory` per command) and saved sessions work unchanged. `remote_server/engine.rs` starts its engine through the server and maps every Windows path in the engine's arguments and settings to Linux (`/mnt/c/...`), so sessions stay in ARMETIQ's app data.
4. **Relays (done).** Keys, MCP, file copies and mirrored SSH sessions. `remote_server/ssh_tests.rs` runs a real SSH session end to end (see its header for the variables it needs).
5. **SSH workspaces (done).** `remote_server/ssh_workspace.rs`: an SSH folder's workspace path is `\\?\armetiq-ssh\<user>@<host>:<port>\<linux path>`, which Windows can't open, and its connection is saved in `remote-targets.json` (no secrets). Password connections need Remember password. Git, the file tree and `@` search run through the server's `exec`, `ls` and `read` requests, which refuse paths outside the folder. Terminals and package scripts use `ssh -tt` in the folder (`terminal/remote.rs`). The SSH picker has "Open folder" (Ctrl+Enter). Worktrees live on the SSH machine in `~/.armetiq-server/worktrees/<checkout key>/` (`remote_server/ssh_worktrees.rs`). The file tree reloads with its Refresh button, as for local folders.
6. **Clean-up (done).** Old engine versions are removed on connect; see Bundle.
