import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { startWorker } from "../src-tauri/src/pi-rpc-worker.js";

const source = new URL("../src-tauri/src/", import.meta.url);
const workerUrl = new URL("stack-worker.js", source).href;
const moduleUrl = (code) => `data:text/javascript,${encodeURIComponent(code)}`;
const rpc = moduleUrl(`
  export { workerCommand } from "${new URL("pi-rpc-worker.js", source).href}";
  export let runPiWorker;
  export function setup(run) { runPiWorker = run; }
`);
const helper = moduleUrl(`let scope;
export const setupScope = (handler) => { scope = handler; };
export function execFile(_file, _args, { signal }, callback) {
  return { stdin: { on() {}, end(input) {
    const { member, action } = JSON.parse(input);
    if (action === 'nestedmembers' && scope) return scope(signal, callback);
    queueMicrotask(() => callback(null, JSON.stringify({ text: action === 'checkout' ? member.path : '', isError: false })));
  } } };
}`);
const schemas = moduleUrl("export const Type = new Proxy({}, { get: () => (value) => value });");
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === workerUrl && specifier === "./pi-rpc-worker.js") return next(rpc, context);
    if (context.parentURL === workerUrl && specifier === "node:child_process") return next(helper, context);
    if (context.parentURL?.startsWith(source.href) && specifier === "typebox") return next(schemas, context);
    return next(specifier, context);
  },
});
const [{ default: coordinator }, { default: worker, delegate }, { setup }, { setupScope }] = await Promise.all([
  import(new URL("stack-coordinator.js", source)), import(workerUrl), import(rpc), import(helper),
]).finally(() => hooks.deregister());

function extension(register) {
  const handlers = new Map();
  const tools = new Map();
  const commands = new Map();
  register({
    on(name, handler) { handlers.set(name, [...(handlers.get(name) ?? []), handler]); },
    registerTool(tool) { tools.set(tool.name, tool); },
    registerCommand(name, command) { commands.set(name, command); },
    setActiveTools() {},
    getActiveTools: () => [],
    getThinkingLevel: () => "off",
    appendEntry() {},
  });
  return {
    async emit(name, event, ctx) {
      for (const handler of handlers.get(name) ?? []) await handler(event, ctx);
    },
    tools,
    commands,
  };
}

test("stack usage keeps the repo_work call ID and accounts for a titled child whose stream disconnects", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "armetiq-stack-spend-"));
  const manifest = join(root, "stack.json");
  await writeFile(manifest, JSON.stringify({ members: [{ label: "repo", path: root, target: { kind: "local" } }] }));
  const mcp = join(root, "stack-mcp", `local-${createHash("sha256").update(root).digest("hex")}.json`);
  await mkdir(join(root, "stack-mcp"));
  await writeFile(mcp, "{}");
  const env = {
    PI_CODING_AGENT_DIR: join(root, "coordinator-agent"), OPENAI_API_KEY: "fixture-key",
    ARMETIQ_STACK_MANIFEST: manifest, ARMETIQ_STACK_WORKER_SCRATCH: join(root, "bundle"), ARMETIQ_STACK_USAGE: "1",
    ARMETIQ_STACK_PI: "fixture", ARMETIQ_STACK_HELPER_EXE: "fixture", ARMETIQ_STACK_NATIVE: "", ARMETIQ_STACK_SKILLS: "",
  };
  const previous = Object.keys(env).map((key) => [key, process.env[key]]);
  Object.assign(process.env, env);
  const parent = extension(coordinator);
  const lead = extension(worker);
  t.after(async () => {
    await parent.emit("session_shutdown");
    await lead.emit("session_shutdown");
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, { force: true, recursive: true });
  });

  const model = { provider: "fixture", id: "model", name: "Fixture" };
  const signal = new AbortController().signal;
  const turn = (cost, stopReason = "stop") => ({
    role: "assistant", stopReason, content: [{ type: "text", text: "not telemetry" }],
    usage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, reasoning: "not telemetry", cost: { total: cost } },
  });
  const usage = [];
  const prefix = "armetiq-stack-usage:";
  const ctx = { model, signal, ui: { notify(message) {
    if (message.startsWith(prefix)) usage.push(JSON.parse(message.slice(prefix.length)));
  } } };
  const agentDirs = new Set();
  setup(async ({ args, cwd, env, onRecord, prepare }) => {
    assert.equal(cwd, root);
    assert.equal(env.ARMETIQ_STACK_USAGE, undefined);
    assert.equal(env.OPENAI_API_KEY, undefined);
    assert.equal(env.ARMETIQ_EXTERNAL_MCP, mcp);
    assert.ok(args.includes("--no-approve") && args.includes("builtin:mcp"));
    assert.ok(env.PI_CODING_AGENT_DIR.startsWith(join(root, "worker-agent")));
    assert.ok(!agentDirs.has(env.PI_CODING_AGENT_DIR));
    agentDirs.add(env.PI_CODING_AGENT_DIR);
    let assignment;
    await prepare({ async request({ type, message }) {
      assert.equal(type, "prompt");
      assert.ok(message.startsWith("/armetiq-stack-init "));
      assignment = JSON.parse(message.slice("/armetiq-stack-init ".length));
      return { disposition: "handled" };
    } });
    const message = assignment.lead ? turn(0.25) : turn(0.5, "aborted");
    onRecord({ type: "message_start", message });
    onRecord({ type: "message_end", message });
    if (!assignment.lead) throw new Error("fixture disconnect");
    await lead.commands.get("armetiq-stack-init").handler(JSON.stringify(assignment));
    const event = { systemPromptOptions: {} };
    await lead.emit("before_agent_start", event);
    assert.match(event.systemPromptOptions.sections.armetiq_worker, /bash.*do not cd to the repo root/i);
    const result = await lead.tools.get("subagent").execute("child-call", { task: "private task" }, signal, undefined, {
      ...ctx,
      ui: { notify(message) { onRecord({ type: "extension_ui_request", method: "notify", message }); } },
      modelRegistry: {
        getAvailable: () => [model],
        streamSimple: () => ({ result: async () => turn(0.125) }),
      },
    });
    assert.equal(result.isError, true);
    onRecord({ type: "agent_settled", aborted: false });
    return "lead answer";
  });
  await parent.emit("input", {}, ctx);
  await parent.emit("agent_start", {}, ctx);
  await parent.tools.get("repo_work").execute("parent-call", { repo: "1:repo", prompt: "private task" }, signal, undefined, ctx);
  await parent.emit("turn_end", { entries: [], toolResults: [] }, { ...ctx, hasPendingMessages: () => false });
  const byWorker = (id) => usage.filter(({ workerId }) => workerId === id);
  for (const [id, costUsd, complete] of [["lead", 0.25, true], ["lead/1", 0.5, false], ["lead/1/title", 0.125, true]]) {
    const entry = { callId: "parent-call", workerId: id };
    assert.deepEqual(byWorker(id), [
      { ...entry, phase: "started" },
      { ...entry, phase: "assistant", complete, costUsd, input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
      { ...entry, phase: "ended", complete },
    ]);
  }
  assert.equal(usage.length, 9);
  assert.equal(agentDirs.size, 2);
});

test("cancelling a local stack lead during scope discovery closes both operations before sending its task", async (t) => {
  const root = resolve("synthetic-stack");
  const env = {
    ARMETIQ_STACK_WORKER_SCRATCH: root, ARMETIQ_STACK_PI: "fixture", ARMETIQ_STACK_HELPER_EXE: "fixture",
  };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  const controller = new AbortController();
  t.after(() => { controller.abort(); setupScope(undefined); });
  const events = [];
  setupScope((signal, done) => {
    events.push("scanning");
    signal.addEventListener("abort", () => {
      events.push("scan cancelled");
      done(new Error("cancelled"));
    }, { once: true });
  });
  setup(async ({ prepare, signal }) => {
    events.push("spawned");
    const closed = Promise.withResolvers();
    const worker = {
      closed: closed.promise,
      close() { events.push("worker closed"); closed.resolve(); },
      request() { assert.fail("Sent an RPC before scope discovery completed"); },
    };
    await startWorker(worker, signal, () => prepare(worker));
    assert.fail("Sent the task without its checkout scope");
  });
  const member = { path: root, target: { kind: "local" } };
  const pending = assert.rejects(delegate({ member, members: [member, { ...member, path: join(root, "nested") }],
    lead: true, skills: [] }, "task", { provider: "fixture", id: "model" }, "off", controller.signal, {}), /cancelled/);
  await setImmediate();
  assert.deepEqual(events, ["spawned", "scanning"]);
  controller.abort();
  await pending;
  assert.ok(events.includes("worker closed"));
  assert.ok(events.includes("scan cancelled"));
});
