# Windows sandbox launcher

Build on Windows with `cargo build --locked --manifest-path tools/sandboxed/Cargo.toml`.
Launch the resulting binary directly, not through a shell:

```text
armetiq-sandboxed.exe <absolute attempt root> <absolute executable within root> [literal args...]
armetiq-sandboxed.exe --validate <absolute attempt root>
```

Use a fresh private directory on a local NTFS drive, stage regular copies of the executable and its dependencies, and set the launcher's working directory somewhere inside the root. The caller must exclusively own the staging directory and keep it stable during setup. Reparse points and multiply linked staged files are rejected. The launcher changes the staged tree's ACLs and integrity labels; the caller removes the entire attempt directory when finished.

Redirect the three standard streams. The launcher passes those handles to the worker without buffering or rewriting their bytes. Supply a clean environment with an explicit `PATH`, the Windows `SystemRoot`, and `USERPROFILE`, `LOCALAPPDATA`, `APPDATA`, `TEMP`, and `TMP` inside the attempt directory. Windows adds some standard system and identity variables and redirects app data and temp paths to the AppContainer profile.

Each launch uses a new AppContainer with no network capabilities and an atomic kill-on-close job. The launcher terminates and drains the job before returning from a normal exit, including when a worker leaves detached descendants. Worker exits return the original Windows exit code; launcher errors print to stderr and return 125. Ctrl+C, Ctrl+Break and loss of the direct parent trigger cleanup. Forced termination still closes the job but can leave Windows AppContainer profile registration behind.

After the launcher exits normally, use `--validate` before host grading. It checks metadata without modifying ACLs and returns 0 only for a valid tree; a rejected or unreadable tree returns 125. It does not repair the tree or guard against separate processes that can modify it after validation.

Windows resources already shared with AppContainers remain accessible. Node works in a standard AppContainer but does not start in a capability-free less-privileged AppContainer on the tested Windows configuration. Nested Node processes cannot use libuv's default named pipes here. Preload `child-process.mjs` inside the container with `ARMETIQ_SANDBOX_STDIO_DIR` pointing at a private directory directly under the attempt root. Stage each project in its own subdirectory. Direct Git launches stop repository discovery at the attempt root so plain folders do not trigger access to the denied parent. It supports finite `spawnSync` input, `spawn` output, and direct `execFile`/`execFileSync` calls. For the native graph and stack helpers and Code Graph’s Git `cat-file` batches, `execFile` buffers up to 64 KiB of input and starts the child when the caller ends stdin. The benchmark adds `fixtures/rpc-process.mjs` for duplex Node protocols. IPC and general async piped stdin are not available. Limits on captured bytes do not cap disk usage.

Run the native checks after building the debug binary:
`node --test --test-concurrency=1 tools/sandboxed/*.test.mjs`.
