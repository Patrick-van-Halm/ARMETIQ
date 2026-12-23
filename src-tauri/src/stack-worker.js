import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Type } from "typebox";
import { generateTitle, modelUsage, usageNumbers } from "./name-session.js";
import { outputStyle } from "./output-style.js";
import { runPiWorker, workerCommand } from "./pi-rpc-worker.js";
import { registerSkillReader } from "./skill-reading.js";
import { checkoutRouter, checkoutScopeBlock, installCheckoutGuard } from "./stack-checkout.js";
import { serverProfiles } from "./lsp-servers.js";
import { workerPullRequestEvidence } from "./stack-task-state.js";
import { registerTranscriptRedaction } from "./transcript-redaction.js";
import { finishWorkerUsage, onWorkerRecord, workerTaskLabel } from "./subagent-runtime.js";

export const outputLimit = 12_000;
export const instructionsLimit = 64_000;
export const stackUsagePrefix = "armetiq-stack-usage:";

function relayUsage(message, publish) {
  let notice;
  try {
    notice = JSON.parse(message.slice(stackUsagePrefix.length));
  } catch {
    return;
  }
  if (typeof notice?.workerId !== "string" || !/^lead\/\d+(?:\/title)?$/.test(notice.workerId)) return;
  const { workerId, phase, complete } = notice;
  if (phase === "started") publish({ workerId, phase });
  else if (phase === "ended") publish({ workerId, phase, complete: complete === true });
  else if (phase === "assistant") publish({ workerId, phase, ...usageNumbers(notice), complete: complete === true });
}
export const problem = (error) => error instanceof Error ? error.message : "Stack work failed.";

export function toolResult(text, isError = false) {
  const suffix = "\n[Output truncated]";
  return {
    content: [{ type: "text", text: text.length > outputLimit ? text.slice(0, outputLimit - suffix.length) + suffix : text }],
    details: {},
    isError,
  };
}

const updateGap = 250;

// A worker's trace, streamed to the UI as a subagent run at most every `updateGap`.
export function traceRun(id, name, model, effort, onUpdate) {
  const run = { id, name, model: model.name, effort, transcript: [], userAnswers: [] };
  const details = () => ({
    subagent: { id, name: run.name, model: run.model, effort: run.effort, speed: run.speed, tokens: run.tokens, usage: run.usage, transcript: [...run.transcript] },
  });
  let timer;
  run.update = () => {
    timer ??= setTimeout(() => {
      timer = undefined;
      onUpdate?.({ content: [{ type: "text", text: "" }], details: details() });
    }, updateGap);
  };
  run.finish = (text, isError = false) => {
    clearTimeout(timer);
    run.update = () => {};
    return { ...toolResult(text, isError), details: details() };
  };
  return run;
}

const workerExtensions = [
  // tool-exposure.js runs before stack-worker.js so the worker prompt can list deferred tools.
  "model-speed.js", "provider-auth.js", "claude-agent.js", "tool-exposure.js", "stack-worker.js",
  "model-context.js", "overload-retry.js", "token-tools.js", "web-tools.js", "mcp-output.js", "memory.js", "external-mcp.js", "ask-tool.js",
];
// Added to Pi's defaults, as in a normal session. `+`/`-` entries keep deferred tools (git, memory,
// browser_use, web_search and others) callable from codemode and loadable with tool_search.
const checkoutTools = ["+codemode", "+grep", "+find", "+ls", "+tool_search"];
// MCP and saved project trust apply as in a normal session on this checkout.
const commonArgs = ["--no-session", "--no-approve", "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-context-files"];
const extensionArgs = (dir, files) => files.flatMap((file) => ["-e", join(dir, file)]);
const helperExecutable = () => process.env.ARMETIQ_STACK_HELPER_EXE ?? process.env.ARMETIQ_VAULT_EXE;
const filteredEnv = (keys, allow) => Object.fromEntries(keys.filter(allow).map((key) => [key, process.env[key]]));
const helperEnv = (keys = Object.keys(process.env)) => filteredEnv(keys, (key) =>
  /^(systemroot|windir|comspec|path|pathext|home|userprofile|appdata|localappdata|programdata|temp|tmp|tmpdir|ARMETIQ_STACK_TRUST_DIR|ARMETIQ_WSL_HOME)$/i.test(key));
const backendEnv = new Set([
  "ARMETIQ_WSL_DISTRO", "ARMETIQ_JULIA_LS_DEPOT", "ARMETIQ_ELIXIR_LIB", "MIX_HOME",
  ...Object.values(serverProfiles).flatMap(({ entryEnv, wslEntry }) => [entryEnv, wslEntry].filter(Boolean)),
]);
function conversationId() {
  const id = process.env.ARMETIQ_CONVERSATION_ID ?? basename(process.env.ARMETIQ_SESSION_DIR ?? "");
  return /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id) ? id : undefined;
}
// Do not give the checkout shell the coordinator's manifest, repo credentials, or raw provider keys.
const localWorkerEnv = () => {
  const keys = Object.keys(process.env);
  return {
    ...helperEnv(keys),
    ARMETIQ_CONVERSATION_ID: conversationId(),
    ...filteredEnv(keys, (key) =>
      backendEnv.has(key.toUpperCase()) || /^(ProgramFiles(?:\(x86\))?|ProgramW6432|XDG_DATA_HOME|ARMETIQ_(?:STACK_(?:PI|HELPER_EXE|WORKER_SCRATCH)|PI_INSTALL|VAULT_EXE|CREDENTIAL_DIR|CONTEXT_LIMITS|AGENTS_FILE|SPEED_FILE|GRAPH_HELPER|LSP_TOOLS_DIR|PROCESS_OWNERS_DIR))$/i.test(key)),
    ...(process.env.ARMETIQ_STACK_TRUST_DIR && { ARMETIQ_MEMORY_DIR: join(dirname(process.env.ARMETIQ_STACK_TRUST_DIR), "memory") }),
    ARMETIQ_SUBAGENT_ROLE: "worker",
  };
};

function checkoutArgs(scratch) {
  return [...commonArgs, "--tools", checkoutTools.join(","), "-e", "builtin:codemode", "-e", "builtin:tool-search", "-e", "builtin:mcp", ...extensionArgs(scratch, workerExtensions)];
}

async function workerProcess({ member, skills }, signal) {
  const native = process.env.ARMETIQ_STACK_NATIVE;
  const scratch = native ? dirname(fileURLToPath(import.meta.url)) : process.env.ARMETIQ_STACK_WORKER_SCRATCH;
  if (!scratch) throw new Error("Stack checkout tools are unavailable.");
  const args = checkoutArgs(scratch);
  if (member.target.kind === "local") {
    const executable = process.env.ARMETIQ_STACK_PI;
    if (!executable) throw new Error("The local Pi worker is unavailable.");
    // Revalidate the recorded checkout, including its Git identity, before every spawn.
    const { text: cwd, isError } = await invokeHelper(member, "checkout", signal);
    if (isError) throw new Error(cwd);
    if (!isAbsolute(cwd)) throw new Error("The stack helper returned an invalid checkout path.");
    // ARMETIQ prepares this member's approved MCP servers at stack launch, keyed by checkout path.
    const mcp = join(dirname(scratch), "stack-mcp", `local-${createHash("sha256").update(cwd).digest("hex")}.json`);
    return { executable, args, cwd, env: {
      ...localWorkerEnv(), PI_CODING_AGENT_DIR: join(dirname(scratch), "worker-agent", randomUUID()),
      ...(existsSync(mcp) && { ARMETIQ_EXTERNAL_MCP: mcp }),
    } };
  }
  args.push("--agent-dir", `/tmp/armetiq-worker-${randomUUID()}`);
  if (native) {
    // All nested workers use their lead's native checkout and share its credential tunnel.
    return {
      executable: join(process.env.ARMETIQ_PI_INSTALL, "pi"),
      args,
      env: { ...process.env, ARMETIQ_STACK_NATIVE: "subagent" },
    };
  }
  const executable = helperExecutable();
  if (!executable) throw new Error("The stack worker helper is unavailable.");
  return {
    executable,
    args: ["--stack-worker"],
    env: {
      ...helperEnv(), ARMETIQ_STACK_WORKER_SCRATCH: scratch, ARMETIQ_SPEED_FILE: process.env.ARMETIQ_SPEED_FILE,
      ARMETIQ_STACK_TERRA_VAULT_DIR: process.env.ARMETIQ_STACK_TERRA_VAULT_DIR,
    },
    launch: { member, args: ["--mode", "rpc", ...args], skills: skills.map((skill) => skill.path), conversation_id: conversationId() },
  };
}

export async function loadRepositoryInstructions(member, signal, fallback = "Could not read repository instructions.") {
  const reply = await invokeHelper(member, "instructions", signal);
  if (reply.isError) throw new Error(reply.text || fallback);
  if (reply.text.length > instructionsLimit) throw new Error("Repository instructions exceed the instruction limit.");
  return reply.text;
}

async function loadNestedMembers(member, members, addresses, signal) {
  const reply = await invokeHelper(member, "nestedmembers", signal, members);
  if (reply.isError) throw new Error(reply.text || "Could not determine stack checkout scope.");
  return JSON.parse(reply.text).map(({ path, member: index, gitlink }) => ({ path, address: addresses[index], gitlink }))
    .sort((a, b) => b.path.length - a.path.length);
}

// One offline Pi tool session per checkout, separate from model-driven repo workers.
export function createCheckoutRouter(options) {
  return checkoutRouter({ ...options, async prepare(member, members, addresses, skills, signal, previous) {
    const scratch = process.env.ARMETIQ_STACK_WORKER_SCRATCH;
    if (!scratch) throw new Error("Stack checkout tools are unavailable.");
    const checkout = await invokeHelper(member, "checkout", signal);
    if (checkout.isError) throw new Error(checkout.text);
    const cwd = checkout.text;
    const local = member.target.kind === "local";
    if (local ? !isAbsolute(cwd) : !cwd.startsWith("/")) throw new Error("The stack helper returned an invalid checkout path.");
    const identity = cwd;
    if (previous?.identity === identity) return previous;
    const nested = await loadNestedMembers(member, members, addresses, signal);
    const args = [...commonArgs, "--tools", checkoutTools.join(","),
      "-e", "builtin:mcp", "-e", "builtin:tool-search", "-e", "builtin:codemode",
      ...extensionArgs(scratch, ["stack-checkout-runtime.js", "overload-retry.js", "token-tools.js", "external-mcp.js"])];
    const executable = local ? process.env.ARMETIQ_STACK_PI : helperExecutable();
    if (!executable) throw new Error("The stack checkout launcher is unavailable.");
    const scope = { nested, skills: local ? skills : skills.map(({ name }) => ({ name })) };
    if (local) {
      const key = createHash("sha256").update(cwd).digest("hex");
      const mcp = join(dirname(scratch), "stack-mcp", `local-${key}.json`);
      return { identity, scope, launch: { executable, args, cwd, env: {
        ...localWorkerEnv(), PI_CODING_AGENT_DIR: join(dirname(scratch), "checkout-agent", key),
        ...(existsSync(mcp) && { ARMETIQ_EXTERNAL_MCP: mcp }),
      } } };
    }
    return { identity, scope, launch: {
      executable, args: ["--stack-worker"], env: { ...helperEnv(), ARMETIQ_STACK_WORKER_SCRATCH: scratch },
      launch: { member, args: ["--mode", "rpc", ...args], skills: skills.map(({ path }) => path), direct: true, conversation_id: conversationId() },
    } };
  } });
}

// Runs one task in a fresh repo worker. A lead can start subagents on the same repo; they cannot.
export async function delegate({ members, ...assignment }, prompt, model, level, signal, run) {
  const readEvidence = workerPullRequestEvidence();
  const publish = run.onUsage;
  const workerId = assignment.lead ? "lead" : `lead/${assignment.subagent}`;
  const observeAssistant = publish && ((usage) => publish({ workerId, phase: "assistant", ...usage }));
  publish?.({ workerId, phase: "started" });
  try {
    const needsScope = assignment.lead && members?.length > 1;
    const overlapScope = needsScope && assignment.member.target.kind === "local";
    const readScope = (active) => loadNestedMembers(assignment.member, members, assignment.addresses, active);
    if (needsScope && !overlapScope) assignment.nestedMembers = await readScope(signal);
    return await runPiWorker({
      ...await workerProcess(assignment, signal),
      // Lets the worker's browser and research requests reach the caller's UI (`run.ui`).
      onStart: (worker) => Object.assign(run, { worker, signal }),
      model,
      effort: level,
      prepare: async (worker) => {
        if (overlapScope) {
          // Start Pi after checkout validation, but don't send the task until its scope is installed.
          const stopped = new AbortController();
          void worker.closed.then(() => stopped.abort());
          try {
            assignment.nestedMembers = await readScope(AbortSignal.any([signal, stopped.signal]));
          } catch (error) {
            if (!signal.aborted && worker.error) throw new Error(worker.error);
            throw error;
          }
        }
        await workerCommand(worker, `/armetiq-stack-init ${JSON.stringify({
          ...assignment, ...(publish && assignment.lead && { observeUsage: true }),
        })}`, "The Pi worker rejected its checkout scope.");
      },
      message: `Repository task:\n${prompt}`,
      signal,
      onReady: run.onReady,
      onRecord: (record) => {
        // Forward only the scoped copy, never the child's uncorrelated notification as well.
        if (record?.type === "extension_ui_request" && record.method === "notify" && record.message?.startsWith(stackUsagePrefix)) {
          if (publish && assignment.lead) relayUsage(record.message, publish);
          return;
        }
        onWorkerRecord(run, record, observeAssistant);
        const evidence = readEvidence(record);
        if (evidence) run.onPullRequest?.(evidence);
      },
    });
  } finally {
    const complete = finishWorkerUsage(run);
    publish?.({ workerId, phase: "ended", complete: complete && !signal.aborted });
  }
}

export function invokeHelper(member, action, signal, payload) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error("Stack work was cancelled."));
    const exe = helperExecutable();
    if (!exe) return reject(new Error("The stack tool helper is unavailable."));
    // Keep provider environment variables and WSLENV out of the target broker.
    const env = helperEnv();
    const child = execFile(exe, ["--stack-tool"], {
      env, signal, windowsHide: true, maxBuffer: action === "search" ? 2 * 1024 * 1024 : 512 * 1024,
      timeout: action === "search" ? 120_000 : 60_000,
    }, (error, stdout) => {
      if (signal.aborted) return reject(new Error("Stack work was cancelled."));
      if (error) return reject(new Error("The stack tool helper failed, timed out, or exceeded its output limit."));
      try {
        const reply = JSON.parse(stdout);
        if (typeof reply?.text !== "string" || typeof reply.isError !== "boolean") throw new Error();
        resolve(reply);
      } catch {
        reject(new Error("The stack tool helper returned an invalid response."));
      }
    });
    child.stdin.on("error", () => child.kill());
    child.stdin.end(JSON.stringify({ member, action, ...(action === "nestedmembers" ? { members: payload } : { patterns: payload }) }));
  });
}

export default function (pi) {
  const native = process.env.ARMETIQ_STACK_NATIVE;
  if (native) {
    // The target server inherits its login environment, which can redirect Git out of this checkout.
    for (const key of Object.keys(process.env)) if (/^GIT_/i.test(key)) delete process.env[key];
  }
  registerTranscriptRedaction(pi);
  process.env.ARMETIQ_STACK_CHECKOUT = "1";
  let assignment;
  const lifetime = new AbortController();
  const stop = () => lifetime.abort();
  process.stdin.once("end", stop);
  pi.on("session_shutdown", async () => {
    process.stdin.removeListener("end", stop);
    stop();
    if (native) {
      const { getAgentDir } = await import("@earendil-works/pi-coding-agent");
      const dir = getAgentDir();
      if (/^\/tmp\/armetiq-worker-[0-9a-f-]{36}$/.test(dir)) rmSync(dir, { recursive: true, force: true });
    }
  });
  pi.on("session_start", (_event, ctx) => {
    lifetime.signal.addEventListener("abort", () => ctx.abort(), { once: true });
  });

  pi.registerCommand("armetiq-stack-init", {
    description: "Initialize a private stack worker",
    async handler(args) {
      if (assignment) throw new Error("The worker already has an assignment.");
      assignment = JSON.parse(args);
      installCheckoutGuard(process.cwd(), assignment.nestedMembers ?? []);
      // Extension tools activate on registration; hide those this assignment can't use.
      const hidden = [...(assignment.lead ? [] : ["subagent"]), ...(assignment.skills?.length ? [] : ["read_skill"])];
      pi.setActiveTools(pi.getActiveTools().filter((name) => !hidden.includes(name)));
    },
  });
  pi.on("input", () => assignment ? { action: "continue" } : { action: "handled" });
  pi.on("tool_call", (event, ctx) => {
    if (assignment) return checkoutScopeBlock(event, ctx.cwd, assignment.nestedMembers ?? []);
  });
  // A section keeps Pi's base prompt (working directory, tool guidelines) and the batching rules
  // token-tools.js adds; replacing the whole prompt dropped them and workers fell back to bash.
  pi.on("before_agent_start", (event) => {
    event.systemPromptOptions.sections ??= {};
    event.systemPromptOptions.sections.armetiq_worker = `ARMETIQ ${assignment.lead ? "lead worker" : `subagent ${assignment.subagent} of the lead worker`} for ${JSON.stringify(assignment.repo)}. ` +
      "Work only in the assigned checkout. Each bash and check call starts at its root. Run commands directly with repo-relative paths; do not cd to the repo root. Use cd only for a required subdirectory. " +
      "Use the checkout instructions below without rereading them. Run named, authorized programs once without searching first: bash for checkout utilities and exact output; check for test suites, builds and lint. Stop dependent work on a failed prerequisite. " +
      "No credential file access. Use ask only for a decision only the user can make. " +
      (assignment.nestedMembers?.length
        ? `Nested paths ${JSON.stringify(assignment.nestedMembers.map(({ path, address }) => ({ path, address })))} belong to the listed addresses; use HANDOFF TO instead of reading or editing them. `
        : "") +
      (assignment.lead
        ? `Stack addresses: ${JSON.stringify(assignment.addresses)}. ` +
          "If blocked on another repo, stop with a checkpoint and HANDOFF TO <repo address>: <specific question>. Address replies to the sender. " +
          "Delegate substantial independent parts to subagents; start independent ones together, give each the files it owns, never edit files a running subagent owns, and verify their reports. Do small or tightly coupled work yourself. "
        : "If blocked, including on another repo, stop and report what you need to the lead. ") +
      "For issue and PR work, verify the repo, head and base, look for an existing PR before creating one, and verify remote state after an ambiguous failure before retrying. Run PR creation separately. For a live GitHub lookup, use a standalone gh pr list --repo OWNER/REPO --head BRANCH --base BASE --state open --json url,headRefName,baseRefName,state,isCrossRepository so an exact same-repo match can survive interruption. Do not copy credentials or assume a failed lookup invalidates a confirmed result. " +
      "Reuse conclusive results unless inputs changed or a repeat is required. If approval or permission was refused, report denied even on a nonzero exit. Never retry a denial. Include requested file values already available, not just paths. Summarize findings, changes and checks, not transcripts.\n\n" +
      `${outputStyle}\n\n` +
      `Repository instructions for this checkout only:\n${assignment.instructions || "(none)"}` +
      (assignment.skills?.length ? `\n\nOutline applicable skills with read_skill, then read relevant sections and prerequisites. Batch independent skill calls with codemode. Enabled skills: ${JSON.stringify(assignment.skills.map(({ name }, index) => ({ id: index + 1, name })))}` : "");
  });

  registerSkillReader(pi, (id) => {
    const skills = assignment?.skills;
    const index = typeof id === "number" ? id - 1 : skills?.findIndex((skill) => skill.name === id);
    const skill = skills?.[index];
    if (!skill || !native) return skill;
    const path = process.env[`ARMETIQ_STACK_SKILL_${index}`];
    return path && { ...skill, path };
  });

  if (native === "subagent") return;
  let nextId = 1;
  pi.registerTool({
    name: "subagent",
    label: "Subagent",
    description: "Run a self-contained task in a fresh worker on this repo and wait for its report. It shares this checkout and instructions, not this conversation, so include every detail it needs. Call several at once to run them in parallel.",
    parameters: Type.Object({ task: Type.String({ minLength: 1, maxLength: 16_000 }) }),
    async execute(_id, { task }, signal, onUpdate, ctx) {
      if (!assignment?.lead) return toolResult("Only the repo lead can start subagents.", true);
      if (!ctx.model) return toolResult("No model is selected.", true);
      const id = String(nextId++);
      const level = pi.getThinkingLevel();
      const run = traceRun(id, workerTaskLabel(task), ctx.model, level, onUpdate);
      run.ui = ctx.ui;
      // Checkpoint evidence as it arrives, even if this subagent never returns.
      run.onPullRequest = (evidence) => onUpdate?.({ ...toolResult(""), details: { pullRequestEvidence: evidence } });
      // Repository workers retain their independent title and spend reporting.
      if (assignment.observeUsage === true) {
        run.onUsage = (notice) => ctx.ui.notify(`${stackUsagePrefix}${JSON.stringify(notice)}`);
      }
      const naming = generateTitle(task, ctx, ctx.model, run.onUsage && (() => {
        const workerId = `lead/${id}/title`;
        run.onUsage({ workerId, phase: "started" });
        return (message) => {
          if (message) run.onUsage({ workerId, phase: "assistant", ...modelUsage(message) });
          run.onUsage({ workerId, phase: "ended", complete: Boolean(message) });
        };
      })).catch(() => "").then((name) => {
        if (name) {
          run.name = name;
          run.update();
        }
      });
      try {
        const active = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
        const answer = await delegate({ ...assignment, lead: false, subagent: id }, task, ctx.model, level, active, run);
        let timer;
        try {
          await Promise.race([naming, new Promise((resolve) => { timer = setTimeout(resolve, 5_000); })]);
        } finally {
          clearTimeout(timer);
        }
        return run.finish(`Subagent ${id}:\n${answer}`);
      } catch (error) {
        return run.finish(`Subagent ${id}: ${problem(error)}`, true);
      }
    },
  });
}
