use std::{
    path::Path,
    process::{Command, Stdio},
};

use tauri::{AppHandle, Manager};

pub(crate) fn write_coding_tools(scratch: &Path) -> Result<(), String> {
    let token_tools = scratch.join("token-tools.js");
    std::fs::write(&token_tools, include_str!("token-tools.js"))
        .and_then(|()| {
            std::fs::write(
                scratch.join("ripgrep-options.js"),
                include_str!("ripgrep-options.js"),
            )
        })
        .and_then(|()| {
            std::fs::write(
                scratch.join("code-navigation.js"),
                include_str!("code-navigation.js"),
            )
        })
        .and_then(|()| {
            [
                ("code-tool.js", include_str!("code-tool.js")),
                ("shell-lookup.js", include_str!("shell-lookup.js")),
                ("memory.js", include_str!("memory.js")),
                ("memory-store.js", include_str!("memory-store.js")),
                ("memory-recall.js", include_str!("memory-recall.js")),
                ("tool-declarations.js", include_str!("tool-declarations.js")),
                ("codemode-output.js", include_str!("codemode-output.js")),
                ("file-tools.js", include_str!("file-tools.js")),
                ("run-output.js", include_str!("run-output.js")),
                ("workspace-tools.js", include_str!("workspace-tools.js")),
                ("wait-for.js", include_str!("wait-for.js")),
                ("process-status.js", include_str!("process-status.js")),
                ("lsp-client.js", include_str!("lsp-client.js")),
                ("lsp-discovery.js", include_str!("lsp-discovery.js")),
                ("lsp-install.js", include_str!("lsp-install.js")),
                ("lsp-launchers.js", include_str!("lsp-launchers.js")),
                ("lsp-locations.js", include_str!("lsp-locations.js")),
                ("lsp-navigation.js", include_str!("lsp-navigation.js")),
                ("lsp-owned-tcp.js", include_str!("lsp-owned-tcp.js")),
                ("lsp-project.js", include_str!("lsp-project.js")),
                ("lsp-roots.js", include_str!("lsp-roots.js")),
                ("lsp-servers.js", include_str!("lsp-servers.js")),
                ("lsp-tool-paths.js", include_str!("lsp-tool-paths.js")),
                ("lsp-unity.js", include_str!("lsp-unity.js")),
                ("lsp-vue.js", include_str!("lsp-vue.js")),
                ("lsp-wsl.js", include_str!("lsp-wsl.js")),
                ("lsp-actions.js", include_str!("lsp-actions.js")),
                ("ts-actions.js", include_str!("ts-actions.js")),
                ("code-edits.js", include_str!("code-edits.js")),
                ("code-actions.js", include_str!("code-actions.js")),
                ("code-backends.js", include_str!("code-backends.js")),
                ("affected-tests.js", include_str!("affected-tests.js")),
                ("structural-search.js", include_str!("structural-search.js")),
                ("program-finder.js", include_str!("program-finder.js")),
                ("instruction-audit.js", include_str!("instruction-audit.js")),
                ("local-contracts.js", include_str!("local-contracts.js")),
                ("stack-contracts.js", include_str!("stack-contracts.js")),
                ("contract-findings.js", include_str!("contract-findings.js")),
                ("contract-syntax.js", include_str!("contract-syntax.js")),
                ("graph-query.js", include_str!("graph-query.js")),
                ("graph-git-env.js", include_str!("graph-git-env.js")),
                ("graph-imports.js", include_str!("graph-imports.js")),
                (
                    "graph-import-languages.js",
                    include_str!("graph-import-languages.js"),
                ),
                (
                    "graph-import-resolver.js",
                    include_str!("graph-import-resolver.js"),
                ),
                ("graph-import-scan.js", include_str!("graph-import-scan.js")),
                ("graph-changes.js", include_str!("graph-changes.js")),
                (
                    "graph-changes-evidence.js",
                    include_str!("graph-changes-evidence.js"),
                ),
                ("graph-changes-git.js", include_str!("graph-changes-git.js")),
                ("graph-lsp.js", include_str!("graph-lsp.js")),
                (
                    "graph-changes-live-symbols.js",
                    include_str!("graph-changes-live-symbols.js"),
                ),
                (
                    "graph-changes-declarations.js",
                    include_str!("graph-changes-declarations.js"),
                ),
                (
                    "graph-import-local.js",
                    include_str!("graph-import-local.js"),
                ),
                (
                    "graph-import-lexical.js",
                    include_str!("graph-import-lexical.js"),
                ),
                ("graph-trace.js", include_str!("graph-trace.js")),
                ("graph-trace-tauri.js", include_str!("graph-trace-tauri.js")),
            ]
            .into_iter()
            .try_for_each(|(name, source)| std::fs::write(scratch.join(name), source))
        })
        .and_then(|()| {
            std::fs::write(
                scratch.join("mutation-check.js"),
                include_str!("mutation-check.js"),
            )
        })
        .and_then(|()| std::fs::write(scratch.join("mcp-output.js"), include_str!("mcp-output.js")))
        .map_err(|err| format!("Could not prepare coding tools: {err}"))?;
    write_web_tools(scratch)
}

fn write_web_tools(scratch: &Path) -> Result<(), String> {
    std::fs::write(scratch.join("web-tools.js"), include_str!("web-tools.js"))
        .and_then(|()| std::fs::write(scratch.join("read-views.js"), include_str!("read-views.js")))
        .and_then(|()| {
            std::fs::write(
                scratch.join("enclosing-blocks.js"),
                include_str!("enclosing-blocks.js"),
            )
        })
        .and_then(|()| std::fs::write(scratch.join("screenshot.js"), include_str!("screenshot.js")))
        .and_then(|()| {
            std::fs::write(
                scratch.join("computer-use.js"),
                include_str!("computer-use.js"),
            )
        })
        .and_then(|()| {
            std::fs::write(
                scratch.join("agent-desktop.js"),
                include_str!("agent-desktop.js"),
            )
        })
        .and_then(|()| {
            std::fs::write(
                scratch.join("web-html.js"),
                include_bytes!(concat!(env!("OUT_DIR"), "/web-html.js")),
            )
        })
        .map_err(|err| format!("Could not prepare web tools: {err}"))
}

/// Builds the Pi engine command: ARMETIQ's extensions, tools, and environment for one session.
/// Extension sources are written to `scratch`, which must outlive the process.
pub fn build(
    executable: &Path,
    workspace_session: Option<(&Path, &Path, bool, &Path)>,
    app: &AppHandle,
    stack_manifest: Option<&Path>,
    scratch: &Path,
    speed_file: &Path,
    one_off: bool,
) -> Result<Command, String> {
    let extension = scratch.join("model-speed.js");
    let auth_extension = scratch.join("provider-auth.js");
    let claude_extension = scratch.join("claude-agent.js");
    let replay_extension = scratch.join("session-replay.js");
    let context_extension = scratch.join("model-context.js");
    let retry_extension = scratch.join("overload-retry.js");
    let vault_exe = std::env::current_exe()
        .map_err(|err| format!("Could not locate credential helper: {err}"))?;
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|err| format!("Could not locate secure credential storage: {err}"))?;
    let credential_dir = app_data.join("credentials");
    std::fs::write(&extension, include_str!("model-speed.js"))
        .and_then(|()| std::fs::write(&auth_extension, include_str!("provider-auth.js")))
        .and_then(|()| std::fs::write(&claude_extension, include_str!("claude-agent.js")))
        .and_then(|()| std::fs::write(&replay_extension, include_str!("session-replay.js")))
        .and_then(|()| std::fs::write(&retry_extension, include_str!("overload-retry.js")))
        .and_then(|()| std::fs::write(&context_extension, include_str!("model-context.js")))
        .and_then(|()| {
            std::fs::write(
                scratch.join("output-style.js"),
                include_str!("output-style.js"),
            )
        })
        .and_then(|()| {
            [
                ("acp-agents.js", include_str!("acp-agents.js")),
                ("acp-connection.js", include_str!("acp-connection.js")),
                ("acp-provider.js", include_str!("acp-provider.js")),
                ("acp-usage.js", include_str!("acp-usage.js")),
                ("provider-usage.js", include_str!("provider-usage.js")),
                ("usage-sources.js", include_str!("usage-sources.js")),
                ("claude-usage.js", include_str!("claude-usage.js")),
                ("acp-session.js", include_str!("acp-session.js")),
                ("acp-tool-server.js", include_str!("acp-tool-server.js")),
                ("acp-transcript.js", include_str!("acp-transcript.js")),
                (
                    "transcript-redaction.js",
                    include_str!("transcript-redaction.js"),
                ),
                ("name-session.js", include_str!("name-session.js")),
                ("stack-task-state.js", include_str!("stack-task-state.js")),
                ("pi-rpc-worker.js", include_str!("pi-rpc-worker.js")),
                ("subagent.js", include_str!("subagent.js")),
                ("worker-pool.js", include_str!("worker-pool.js")),
                ("agent-flow.js", include_str!("agent-flow.js")),
                ("flow-quota.js", include_str!("flow-quota.js")),
                ("chat-quota.js", include_str!("chat-quota.js")),
                // Shared by subagent.js and stack-coordinator.js.
                (
                    "background-reports.js",
                    include_str!("background-reports.js"),
                ),
                ("subagent-runtime.js", include_str!("subagent-runtime.js")),
                // Imported by every extension that registers an on-demand tool.
                ("tool-exposure.js", include_str!("tool-exposure.js")),
                ("graph-tool.js", include_str!("graph-tool.js")),
            ]
            .into_iter()
            .try_for_each(|(name, source)| std::fs::write(scratch.join(name), source))
        })
        .and_then(|()| {
            std::fs::write(
                scratch.join("speed-models.json"),
                include_str!("speed-models.json"),
            )
        })
        .map_err(|err| format!("Could not prepare model controls: {err}"))?;
    let install = executable
        .parent()
        .ok_or("Pi installation directory is unavailable.")?;
    let mut cmd = Command::new(executable);
    cmd.args(["--mode", "rpc"])
        .env("ARMETIQ_PI_INSTALL", install);
    if let Some((cwd, session_dir, resume, main_root)) = workspace_session {
        crate::tool_settings::apply_skills(app, &mut cmd, main_root, stack_manifest, scratch)?;
        cmd.current_dir(cwd)
            .env("ARMETIQ_GRAPH_HELPER", &vault_exe)
            .env("ARMETIQ_GRAPH_TRUST_DIR", app_data.join("ssh"))
            .arg("--session-dir")
            .arg(session_dir)
            .env("ARMETIQ_SESSION_DIR", session_dir)
            .arg("-e")
            .arg(scratch.join("name-session.js"));
        if let Some(id) = session_dir
            .file_name()
            .and_then(|name| name.to_str())
            .and_then(|name| uuid::Uuid::parse_str(name).ok())
        {
            cmd.env("ARMETIQ_CONVERSATION_ID", id.to_string()).env(
                "ARMETIQ_PROCESS_OWNERS_DIR",
                app_data.join("process-owners"),
            );
        }
        if resume {
            cmd.arg("--continue");
        }
    } else {
        cmd.current_dir(scratch)
            .args([
                "--no-session",
                "--no-builtin-tools",
                "--no-context-files",
                "--no-prompt-templates",
                "--no-extensions",
                "--no-mcp",
                "--no-skills",
            ])
            .env("ARMETIQ_SUBAGENT_PROFILE_REQUIRED", "1");
    }
    if workspace_session.is_some() || one_off {
        std::fs::write(
            scratch.join("armetiq-tools.json"),
            include_str!("armetiq-tools.json"),
        )
        .and_then(|()| {
            std::fs::write(
                scratch.join("armetiq-mcp.js"),
                include_str!("armetiq-mcp.js"),
            )
        })
        .map_err(|err| format!("Could not prepare ARMETIQ MCP: {err}"))?;
        cmd.arg("-e").arg(scratch.join("armetiq-mcp.js"));
    }
    let skill_reader = scratch.join("skill-reading.js");
    if workspace_session.is_some() {
        std::fs::write(&skill_reader, include_str!("skill-reading.js"))
            .map_err(|err| format!("Could not prepare skill reader: {err}"))?;
    }
    if let Some(manifest) = stack_manifest {
        let (checkout, _, _, main) =
            workspace_session.ok_or("A stack requires a workspace session.")?;
        write_coding_tools(scratch)?;
        let coordinator = scratch.join("stack-coordinator.js");
        for (name, source) in [
            ("stack-workspace.js", include_str!("stack-workspace.js")),
            ("stack-routing.js", include_str!("stack-routing.js")),
            ("stack-checkout.js", include_str!("stack-checkout.js")),
            (
                "stack-checkout-runtime.js",
                include_str!("stack-checkout-runtime.js"),
            ),
        ] {
            std::fs::write(scratch.join(name), source)
                .map_err(|err| format!("Could not prepare {name}: {err}"))?;
        }
        std::fs::write(&coordinator, include_str!("stack-coordinator.js"))
            .and_then(|()| {
                std::fs::write(
                    scratch.join("stack-worker.js"),
                    include_str!("stack-worker.js"),
                )
            })
            .and_then(|()| {
                std::fs::write(
                    scratch.join("stack-worker-scope.js"),
                    include_str!("stack-worker-scope.js"),
                )
            })
            .and_then(|()| {
                std::fs::write(
                    scratch.join("stack-contracts.js"),
                    include_str!("stack-contracts.js"),
                )
            })
            .map_err(|err| format!("Could not prepare stack tools: {err}"))?;
        let pi = std::fs::canonicalize(executable)
            .map_err(|err| format!("Could not locate Pi for stack workers: {err}"))?;
        let trust = app_data.join("ssh");
        let worker_scratch = crate::stack::prepare_worker(app, scratch, checkout, main, &trust)?;
        let tools = concat!(
            "repo_work,repo_steer,code_graph,ask,pi_docs,read_session,codemode,",
            "read,write,edit,grep,find,ls,bash,check,code,git,project_info,",
            "process_status,wait_for,instructions_audit,read_skill,checkout_mcp,",
            "memory,web_fetch,web_search,mcp__armetiq__*,browser_use"
        );
        cmd.args([
            "--no-builtin-tools",
            "--no-extensions",
            "--no-mcp",
            "--no-skills",
            "--no-prompt-templates",
            "--no-context-files",
            "--no-approve",
            "--tools",
            tools,
        ])
        .arg("-e")
        .arg("builtin:codemode")
        .arg("-e")
        .arg(scratch.join("stack-workspace.js"))
        .env("ARMETIQ_STACK_MANIFEST", manifest)
        .env("ARMETIQ_STACK_TRUST_DIR", trust)
        .env("ARMETIQ_STACK_PI", pi)
        .env("ARMETIQ_STACK_WORKER_SCRATCH", worker_scratch)
        // Stack sessions load no tool_search, so every tool they list stays declared.
        .env("ARMETIQ_DEFERRED_TOOLS", "");
    }
    if workspace_session.is_some() || one_off {
        let ask_tool = scratch.join("ask-tool.js");
        let loop_verdict = scratch.join("loop-verdict.js");
        std::fs::write(&ask_tool, include_str!("ask-tool.js"))
            .and_then(|()| std::fs::write(&loop_verdict, include_str!("loop-verdict.js")))
            .map_err(|err| format!("Could not prepare conversation tools: {err}"))?;
        let knowledge = scratch.join("pi-knowledge.js");
        std::fs::write(&knowledge, include_str!("pi-knowledge.js"))
            .and_then(|()| {
                std::fs::write(
                    scratch.join("output-excerpts.js"),
                    include_str!("output-excerpts.js"),
                )
            })
            .map_err(|err| format!("Could not prepare documentation and output helpers: {err}"))?;
        cmd.arg("-e")
            .arg(ask_tool)
            .arg("-e")
            .arg(loop_verdict)
            .arg("-e")
            .arg(knowledge);
    }
    if workspace_session.is_some() {
        let session_reader = scratch.join("session-reading.js");
        std::fs::write(&session_reader, include_str!("session-reading.js"))
            .and_then(|()| {
                std::fs::write(
                    scratch.join("session-source.js"),
                    include_str!("session-source.js"),
                )
            })
            .map_err(|err| format!("Could not prepare session reader: {err}"))?;
        cmd.arg("-e").arg(session_reader);
    }
    // Stack workers use their own brokered tools on the recorded target.
    if let Some((cwd, _, _, _)) = workspace_session.filter(|_| stack_manifest.is_none()) {
        crate::external_mcp::apply(app, cwd, scratch, &mut cmd)?;
        cmd.args(["--tools", "+codemode,+grep,+find,+ls"]);
        write_coding_tools(scratch)?;
        let token_tools = scratch.join("token-tools.js");
        cmd.arg("-e")
            .arg(token_tools)
            .arg("-e")
            .arg(skill_reader)
            .arg("-e")
            .arg(scratch.join("memory.js"))
            .env("ARMETIQ_MEMORY_DIR", app_data.join("memory"))
            .arg("-e")
            .arg(scratch.join("mcp-output.js"))
            .arg("-e")
            .arg(scratch.join("tool-exposure.js"));
    }
    if one_off {
        // Keep relative file operations out of the engine's extension directory.
        let cwd = scratch.join("work");
        std::fs::create_dir(&cwd)
            .map_err(|err| format!("Could not prepare the one-off working directory: {err}"))?;
        write_web_tools(scratch)?;
        // One-off chats have no tool_search, so keep their limited tool set visible.
        cmd.current_dir(cwd)
            .args(["--tools", "+bash,+grep,+read,+write"])
            .env("ARMETIQ_DEFERRED_TOOLS", "");
    }
    cmd.env_remove("ARMETIQ_AGENT_DESKTOP_BIN");
    if workspace_session.is_some() && stack_manifest.is_none() {
        let resources = app.path().resource_dir().map_err(|err| err.to_string())?;
        cmd.env(
            "ARMETIQ_AGENT_DESKTOP_BIN",
            resources.join("agent-desktop.exe"),
        );
    }
    if one_off || workspace_session.is_some() {
        cmd.arg("-e").arg(scratch.join("web-tools.js")).env(
            "ARMETIQ_WEB_SEARCH_KEYS",
            crate::web_search_keys::env_value(),
        );
    }
    if stack_manifest.is_none() {
        cmd.arg("-e").arg(scratch.join("subagent.js"));
    }
    cmd.arg("-e")
        .arg(extension)
        .arg("-e")
        .arg(auth_extension)
        .arg("-e")
        .arg(claude_extension)
        .arg("-e")
        .arg(context_extension)
        .arg("-e")
        .arg(retry_extension)
        .arg("-e")
        .arg(scratch.join("chat-quota.js"))
        .arg("-e")
        .arg(replay_extension)
        .arg("-e")
        .arg(scratch.join("provider-usage.js"))
        .env("ARMETIQ_USAGE_FILE", app_data.join("provider-usage.json"))
        .env(
            "ARMETIQ_CONTEXT_LIMITS",
            crate::context_limits::path(&app_data),
        )
        .env("ARMETIQ_VAULT_EXE", vault_exe)
        .env("ARMETIQ_CREDENTIAL_DIR", credential_dir)
        .env("ARMETIQ_SPEED_FILE", speed_file)
        .env(
            "ARMETIQ_AGENTS_FILE",
            crate::agent_runtime::manifest_path(&app_data),
        )
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        // ARMETIQ keeps a redacted tail to record why the engine stopped.
        .stderr(Stdio::piped());
    if stack_manifest.is_none() {
        crate::issue_tracker::cli::configure_engine(&mut cmd, &app_data);
        // With several GitHub accounts, `gh` uses the one that fits this workspace's remotes.
        if let Some(token) = workspace_session
            .and_then(|(cwd, ..)| crate::issue_tracker::gh_account::workspace_token(&app_data, cwd))
        {
            cmd.env("GH_TOKEN", token);
        }
        crate::subagent::configure(&mut cmd, &app_data, scratch)?;
    } else {
        // A stack's coordinator has no repository identity. Forward only installed binaries;
        // do not select an account or pass managed CLI credentials to stack processes.
        crate::issue_tracker::cli::configure_engine_path(&mut cmd, &app_data);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    Ok(cmd)
}
