import { lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { setWorkspacePathGuard } from "./code-navigation.js";
import { PiWorker, startWorker, workerCommand } from "./pi-rpc-worker.js";
import { checkoutLogPath } from "./run-output.js";
import { nestedMemberBlock } from "./stack-worker-scope.js";

const runtimeName = "armetiq-checkout";
const supported = new Set([
  "bash", "powershell", "check", "checkout_mcp", "code", "edit", "find", "git", "grep", "instructions_audit", "ls",
  "memory", "process_status", "project_info", "read", "read_skill", "wait_for", "write",
]);
const failure = (text) => ({ content: [{ type: "text", text }], details: {}, isError: true });

export const checkoutRuntime = runtimeName;
export const checkoutMcpName = (name) => /^mcp__\w[\w-]*$/.test(name);
export const checkoutToolAllowed = (name) => supported.has(name);

function within(root, path) {
  const part = relative(root, path);
  return part === "" || (!isAbsolute(part) && part !== ".." && !part.startsWith(`..${sep}`));
}

// Only a genuinely missing component may be walked back. A dangling symlink or
// an inaccessible directory cannot be trusted as the parent of a new file.
function canonicalAncestor(path) {
  let current = path;
  for (;;) {
    try {
      return resolve(realpathSync.native(current), relative(current, path));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      try {
        lstatSync(current);
        throw error;
      } catch (missing) {
        if (missing === error || missing.code !== "ENOENT") throw missing;
      }
      const parent = dirname(current);
      if (parent === current) throw error;
      current = parent;
    }
  }
}

export function checkoutPathBlock(cwd, nestedMembers, value) {
  if (typeof value !== "string") return undefined;
  const input = value.replace(/^@/, "");
  if (/^file:\/\/|[\u00A0\u2000-\u200A\u202F\u205F\u3000]/i.test(input)) return "Use a native checkout-relative path.";
  const path = resolve(cwd, input.replace(/^~(?=[\\/])/, homedir()));
  try {
    const root = realpathSync.native(cwd);
    const actual = canonicalAncestor(path);
    if (!within(cwd, path) || !within(root, actual)) return "Path is outside this stack checkout.";
    for (const member of nestedMembers) {
      const nested = resolve(cwd, member.path);
      const actualNested = canonicalAncestor(nested);
      if (within(nested, path) || (actualNested !== root && within(actualNested, actual))) {
        return `${member.path} belongs to ${member.address}. Use HANDOFF TO ${member.address} instead.`;
      }
    }
  } catch {
    return "Could not verify the path belongs to this stack checkout.";
  }
}

export function installCheckoutGuard(cwd, members) {
  setWorkspacePathGuard((path) => checkoutPathBlock(cwd, members, path), (path) => {
    const scope = resolve(cwd, path);
    const canonicalScope = canonicalAncestor(scope);
    const globs = new Set();
    for (const { path: name } of members) {
      const nested = resolve(cwd, name);
      for (const part of [relative(scope, nested), relative(canonicalScope, canonicalAncestor(nested))]) {
        if (!part || !within(scope, resolve(scope, part))) continue;
        const literal = part.split(sep).map((segment) => segment.replace(/[?*[\]{}\\]/g, "\\$&")).join("/");
        globs.add(`!/${literal}`);
        globs.add(`!/${literal}/**`);
      }
    }
    return [...globs];
  });
}
const pathTools = new Set(["code", "edit", "find", "git", "grep", "instructions_audit", "ls", "project_info", "read", "write"]);

export function checkoutScopeBlock(event, cwd, members) {
  const { toolName, input } = event;
  if (toolName === "bash" || toolName === "powershell" || toolName === "check") {
    return nestedMemberBlock({ toolName, input }, cwd, members);
  }
  if (!pathTools.has(toolName)) return undefined;
  if (toolName === "grep" && input?.options?.some?.((option) => option === "-L" || option === "--follow")) {
    return { block: true, reason: "Following symlinks in a stack search may leave this checkout." };
  }
  const more = Array.isArray(input?.more) ? input.more : [];
  const edits = Array.isArray(input?.edits) ? input.edits : [];
  const paths = [input?.path, ...more.map((path) => typeof path === "string" ? path.replace(/:\d+(?:-\d+)?$/, "") : path), ...edits.map((edit) => edit?.path)];
  for (const path of paths) {
    if ((toolName === "read" || toolName === "grep") && checkoutLogPath(path)) continue;
    const reason = checkoutPathBlock(cwd, members, path);
    if (reason) return { block: true, reason };
  }
}

async function respondToUi(worker, { id, method, title, message, options, placeholder, prefill, notifyType }, call, address) {
  const ui = call?.ctx?.hasUI ? call.ctx.ui : undefined;
  if (method === "notify") {
    ui?.notify(message, notifyType);
    return;
  }
  if (!["confirm", "select", "input", "editor"].includes(method)) return;
  const heading = `${address}: ${title}`;
  const flags = { signal: call?.signal };
  let response = { cancelled: true };
  try {
    if (ui) {
      if (method === "confirm") response = { confirmed: await ui.confirm(heading, message, flags) };
      else {
        const value = method === "select" ? await ui.select(heading, options, flags)
          : method === "input" ? await ui.input(heading, placeholder, flags) : await ui.editor(heading, prefill);
        if (value !== undefined) response = { value };
      }
    }
  } finally {
    worker.send({ type: "extension_ui_response", id, ...response });
  }
}

async function startCheckout(start, slot, config, address, signal) {
  const worker = start({ ...config.launch, onRecord(record) {
    const call = slot.call;
    if (record.type === "extension_ui_request") {
      respondToUi(worker, record, call, address).catch(() => worker.close("Checkout dialog failed."));
      return;
    }
    if (!call || record.parentToolCallId !== `checkout_${call.id}`) return;
    if (record.type === "tool_execution_end") call.result = { ...record.result, isError: record.isError };
    if (record.type === "tool_execution_update") call.onUpdate?.(record.partialResult);
  } });
  slot.worker = worker;
  await startWorker(worker, signal, async () => {
    await worker.request({ type: "set_model", provider: runtimeName, modelId: runtimeName });
    const state = await worker.request({ type: "get_state" });
    if (state?.model?.provider !== runtimeName || state.model.id !== runtimeName) throw new Error("Could not select the offline checkout dispatcher.");
    await worker.request({ type: "set_auto_compaction", enabled: false });
    await workerCommand(worker, `/armetiq-checkout-init ${JSON.stringify(config.scope)}`, "The checkout worker rejected its scope.");
  });
  slot.config = config;
}

export function checkoutRouter({ members, addresses, skills, prepare, start = (options) => new PiWorker(options) }) {
  const lifetime = new AbortController();
  const slots = new Map();
  let nextCall = 0;

  async function run(slot, index, { toolName, args, signal, onUpdate, ctx }) {
    const cancel = () => {
      slot.worker?.close("Stack tool call cancelled.");
      slot.worker = undefined;
    };
    const active = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
    active.throwIfAborted();
    active.addEventListener("abort", cancel, { once: true });
    try {
      const config = await prepare(members[index], members, addresses, skills[index] ?? [], active, slot.config);
      active.throwIfAborted();
      if (slot.worker?.error || slot.config?.identity !== config.identity) {
        slot.worker?.close();
        slot.worker = undefined;
      }
      if (!slot.worker) await startCheckout(start, slot, config, addresses[index], active);
      const worker = slot.worker;
      const id = String(++nextCall);
      const call = { id, onUpdate, result: undefined, ctx, signal: active };
      slot.call = call;
      // Staging only records arguments; the tool doesn't run until the following prompt.
      await startWorker(worker, active, () => workerCommand(worker,
        `/armetiq-checkout-call ${JSON.stringify({ id, toolName, args })}`, "The checkout worker rejected its tool call."));
      await worker.prompt("Dispatch checkout tool.", undefined, active);
      if (!call.result) throw new Error("The checkout worker returned no tool result.");
      return call.result;
    } catch (error) {
      slot.worker?.close();
      slot.worker = undefined;
      slot.config = undefined;
      return failure(active.aborted ? "Stack tool call cancelled." : error instanceof Error ? error.message : "Stack tool call failed.");
    } finally {
      active.removeEventListener("abort", cancel);
      slot.call = undefined;
    }
  }

  return {
    call(member, toolName, args, signal, onUpdate, ctx) {
      const index = members.indexOf(member);
      if (index < 0) return Promise.resolve(failure("Checkout is not a member of this stack."));
      if (!checkoutToolAllowed(toolName)) return Promise.resolve(failure("Tool is not available in a stack checkout."));
      if (lifetime.signal.aborted || signal?.aborted) return Promise.resolve(failure("Stack tool call cancelled."));
      if (!slots.has(index)) slots.set(index, { tail: Promise.resolve() });
      const slot = slots.get(index);
      const operation = slot.tail.then(() => run(slot, index, { toolName, args, signal, onUpdate, ctx }));
      slot.tail = operation.catch(() => {});
      // A caller waiting behind another tool returns on its own cancellation, without killing it.
      if (!signal) return operation;
      return new Promise((done, reject) => {
        const abort = () => done(failure("Stack tool call cancelled."));
        signal.addEventListener("abort", abort, { once: true });
        operation.then((result) => {
          signal.removeEventListener("abort", abort);
          done(result);
        }, (error) => {
          signal.removeEventListener("abort", abort);
          reject(error);
        });
      });
    },
    async endTurn() {
      await Promise.all(Array.from(slots, async ([index, slot]) => {
        const tail = slot.tail;
        await tail;
        // A later call may have reused this checkout while the queue drained.
        if (slots.get(index) !== slot || slot.tail !== tail) return;
        slots.delete(index);
        slot.worker?.close();
      }));
    },
    close() {
      lifetime.abort();
      for (const { worker } of slots.values()) worker?.close();
      slots.clear();
    },
  };
}
