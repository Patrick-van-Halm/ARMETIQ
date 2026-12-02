import { execFile } from "node:child_process";
import { Type } from "typebox";
import { outputStyle } from "./output-style.js";
import { registerSkillReader } from "./skill-reading.js";

export const outputLimit = 12_000;
export const instructionsLimit = 64_000;
export const problem = (error) => error instanceof Error ? error.message : "Stack work failed.";

export function toolResult(text, isError = false) {
  const suffix = "\n[Output truncated]";
  return {
    content: [{ type: "text", text: text.length > outputLimit ? text.slice(0, outputLimit - suffix.length) + suffix : text }],
    details: {},
    isError,
  };
}

export function invokeHelper(member, action, signal, command, patterns) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error("Stack work was cancelled."));
    const exe = process.env.ARMETIQ_VAULT_EXE;
    if (!exe) return reject(new Error("The stack tool helper is unavailable."));
    // Keep provider environment variables and WSLENV out of the target broker.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      /^(systemroot|windir|comspec|path|pathext|home|userprofile|appdata|localappdata|programdata|temp|tmp|tmpdir|ARMETIQ_STACK_TRUST_DIR)$/i.test(key)));
    const child = execFile(exe, ["--stack-tool"], {
      env, signal, windowsHide: true, maxBuffer: action === "search" ? 2 * 1024 * 1024 : 512 * 1024,
      timeout: action === "instructions" ? 60_000 : 120_000,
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
    child.stdin.end(JSON.stringify({ member, action, command, ...(patterns && { patterns }) }));
  });
}

export default function (pi) {
  let assignment;
  const lifetime = new AbortController();
  const stop = () => lifetime.abort();
  process.stdin.once("end", stop);
  pi.on("session_shutdown", () => {
    process.stdin.removeListener("end", stop);
    stop();
  });
  pi.on("session_start", (_event, ctx) => {
    lifetime.signal.addEventListener("abort", () => ctx.abort(), { once: true });
  });

  pi.registerCommand("armetiq-stack-init", {
    description: "Initialize a private stack worker",
    async handler(args) {
      if (assignment) throw new Error("The worker already has an assignment.");
      assignment = JSON.parse(args);
    },
  });
  pi.on("input", () => assignment ? { action: "continue" } : { action: "handled" });
  pi.on("before_agent_start", () => ({
    systemPrompt: `ARMETIQ worker for ${JSON.stringify(assignment.repo)}. Use only this repo via repo_shell (${process.platform === "win32" && assignment.member.target.kind === "local" ? "PowerShell" : "POSIX sh"}). No credential file access. ` +
      `Stack addresses: ${JSON.stringify(assignment.addresses)}. ` +
      "If blocked on another repo, stop with a checkpoint and HANDOFF TO <repo address>: <specific question>. Address replies to the sender. " +
      "Summarize findings, changes and checks, not transcripts.\n\n" +
      `${outputStyle}\n\n` +
      `Root AGENTS.md for this checkout only:\n${assignment.instructions || "(none)"}` +
            (assignment.skills?.length ? `\n\nOutline applicable skills with read_skill, then read relevant sections and prerequisites. Batch independent skill calls with codemode. Enabled skills: ${JSON.stringify(assignment.skills.map(({ name }, index) => ({ id: index + 1, name })))}` : ""),
  }));

  registerSkillReader(pi, (id) => typeof id === "number"
    ? assignment?.skills?.[id - 1]
    : assignment?.skills?.find((skill) => skill.name === id));

  pi.registerTool({
    name: "repo_shell",
    label: "Repository shell",
    description: "Run a shell command on the assigned target, starting in its active checkout.",
    parameters: Type.Object({ command: Type.String({ minLength: 1, maxLength: 16_000 }) }),
    async execute(_id, { command }, signal) {
      if (!assignment) return toolResult("No repository was assigned.", true);
      try {
        const reply = await invokeHelper(assignment.member, "shell", signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal, command);
        return toolResult(reply.text, reply.isError);
      } catch (error) {
        return toolResult(problem(error), true);
      }
    },
  });
}
