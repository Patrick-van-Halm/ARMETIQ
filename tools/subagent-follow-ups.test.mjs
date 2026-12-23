import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";

const source = new URL("../src-tauri/src/", import.meta.url);
const moduleUrl = (code) => `data:text/javascript,${encodeURIComponent(code)}`;
const schemas = moduleUrl("export const Type = new Proxy({}, { get: () => (value) => value });");
const workerUrl = moduleUrl(`
  export { initializeWorker } from "${new URL("pi-rpc-worker.js", source).href}";
  export const workers = [];
  export class PiWorker {
    error = null;
    messages = [];
    constructor({ onRecord }) {
      this.onRecord = onRecord;
      workers.push(this);
    }
    async request({ type, provider, modelId }) {
      if (type === "set_model") this.model = { provider, id: modelId };
      if (type === "get_state") return { model: this.model };
    }
    async prompt(message, _onReady, signal) {
      signal.throwIfAborted();
      this.messages.push(message);
      this.turn = Promise.withResolvers();
      const stop = () => this.close();
      signal.addEventListener("abort", stop, { once: true });
      try {
        return await this.turn.promise;
      } finally {
        signal.removeEventListener("abort", stop);
      }
    }
    finish(text) { this.turn.resolve(text); }
    send(response) { this.messages.push(response); }
    question(id, question, to) {
      this.onRecord({ type: "extension_ui_request", method: "input", id, title: "armetiq-subagent-question:" + JSON.stringify({ question, to }) });
    }
    close(reason) {
      this.error = reason ?? "closed";
      this.turn?.reject(new Error(this.error));
    }
  }
`);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.startsWith(source.href)) {
      if (specifier === "./pi-rpc-worker.js") return next(workerUrl, context);
      if (specifier === "typebox") return next(schemas, context);
    }
    return next(specifier, context);
  },
});
const { default: registerSubagent } = await import(new URL("subagent.js", source)).finally(() => hooks.deregister());
const { workers } = await import(workerUrl);

async function setup(t, entries = [], persist = false) {
  const dir = await mkdtemp(join(tmpdir(), "armetiq-subagent-"));
  const config = {
    ARMETIQ_SUBAGENT_ARGS: join(dir, "args.json"),
    ARMETIQ_SUBAGENT_FILE: join(dir, "subagent.json"),
    ARMETIQ_SUBAGENT_ROLE: undefined,
    ARMETIQ_SPEED_FILE: undefined,
    ARMETIQ_SUBAGENT_PROFILE_REQUIRED: undefined,
    ARMETIQ_BENCH_USAGE: "1",
  };
  const previous = Object.entries(config).map(([key]) => [key, process.env[key]]);
  const apply = ([key, value]) => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };
  const handlers = new Map();
  const reports = [];
  let tool;
  const notices = [];
  const ctx = {
    cwd: dir,
    model: { name: "Fixture" },
    modelRegistry: { getAvailable: () => [] },
    sessionManager: { getEntries: () => entries, getBranch: () => entries, getSessionFile: () => persist ? join(dir, "session.jsonl") : undefined },
    ui: { notify: (message) => notices.push(message) },
  };
  const emit = (event, data) => handlers.get(event)?.(data, ctx);
  t.after(async () => {
    emit("session_shutdown");
    workers.length = 0;
    previous.forEach(apply);
    await rm(dir, { recursive: true, force: true });
  });
  Object.entries(config).forEach(apply);
  await Promise.all([writeFile(config.ARMETIQ_SUBAGENT_ARGS, "[]"), writeFile(config.ARMETIQ_SUBAGENT_FILE, '{"enabled":true}')]);
  await registerSubagent({
    appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
    on: (event, listener) => handlers.set(event, listener),
    registerTool: (registration) => { tool = registration; },
    getThinkingLevel: () => "off",
    sendMessage: ({ content, details }, options) => reports.push({ content, ...details, options }),
  });
  await emit("session_start");
  const execute = (task, id) => tool.execute(task, { task, id }, undefined, undefined, ctx);
  const { details: { subagent: { id } } } = await execute("Initial assignment");
  await setImmediate();
  return { worker: workers.pop(), execute, ctx, followUp: (task) => execute(task, id), reports, notices, emit };
}

test("recalled reports precede the active conversation as tool results arrive", async (t) => {
  const data = { id: "3", task: "Check the build", outcome: "Passed" };
  const { emit } = await setup(t, [{ type: "custom", customType: "armetiq-subagent-checkpoint", data }]);
  const user = { role: "user", content: "Check the tests", timestamp: 100 };
  const result = { role: "toolResult", toolCallId: "check", content: [] };
  const first = emit("context", { messages: [user] }).messages;
  const next = emit("context", { messages: [user, result] }).messages;
  assert.equal(first.at(-1), user);
  assert.match(first[0].content, /Check the build/);
  assert.deepEqual(next, [...first, result]);
  const visible = { customType: "armetiq-subagent", details: { subagent: data } };
  assert.equal(emit("context", { messages: [visible, user] }), undefined);
});

test("a visible older report does not hide a follow-up checkpoint", async (t) => {
  const { worker, followUp, reports, emit } = await setup(t, [], true);
  await followUp("Check the updated build");
  worker.finish("Initial build result");
  await setImmediate();
  worker.finish("Updated build passed");
  await setImmediate();

  const visible = (report) => ({ customType: "armetiq-subagent", details: report });
  const earlier = visible(reports[0]);
  const latest = visible(reports[1]);
  const recalled = emit("context", { messages: [earlier] });
  assert.match(recalled?.messages[0].content ?? "", /Updated build passed/);
  assert.equal(emit("context", { messages: [earlier, latest] }), undefined);
});

test("a restored allocation advances the worker ID without making it resumable", async (t) => {
  const entries = [{ type: "custom", customType: "armetiq-subagent-allocated", data: { id: "3" } }];
  const { worker, execute } = await setup(t, entries);
  assert.deepEqual(worker.messages, ["Subagent 4 assignment:\nInitial assignment"]);
  assert.deepEqual(entries.at(-1), { type: "custom", customType: "armetiq-subagent-allocated", data: { id: "4" } });

  const refused = await execute("Continue the interrupted assignment", "3");
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /Subagent 3 is not available.*No replacement was started/);
});

test("busy follow-ups start once in order, after the current assignment and any questions", async (t) => {
  const { worker, followUp, reports } = await setup(t);
  const [first, second] = await Promise.all([followUp("First follow-up"), followUp("Second follow-up")]);
  for (const accepted of [first, second]) {
    assert.equal(accepted.isError, undefined);
    assert.equal(accepted.details.action, "followed-up");
    assert.match(accepted.content[0].text, /automatically/);
  }
  worker.onRecord({ type: "tool_execution_start", toolName: "edit", parentToolCallId: "batch", toolCallId: "edit",
    args: { path: "main.js", edits: [{ path: "helper.js" }] } });
  worker.onRecord({ type: "message_end", message: { role: "toolResult", toolName: "ask",
    content: [{ type: "text", text: "Q: Target? A: Desktop" }] } });
  worker.question("q1", "Which revision?");
  assert.match(reports[0].content, /Which revision\?/);
  assert.deepEqual(worker.messages, ["Subagent 1 assignment:\nInitial assignment"]);
  const answer = await followUp("The published revision");
  assert.equal(answer.details.action, "answered");
  assert.deepEqual(worker.messages[1], { type: "extension_ui_response", id: "q1", value: "The published revision" });

  worker.finish("Initial evidence");
  await setImmediate();
  assert.equal(reports[1].subagent.task, "Initial assignment");
  assert.equal(reports[1].report.text, "Initial evidence");
  assert.match(reports[1].content, /main\.js[\s\S]*helper\.js[\s\S]*Desktop[\s\S]*Which revision\?[\s\S]*The published revision[\s\S]*Initial evidence/);
  assert.equal(reports[1].attemptId, answer.details.attemptId);
  assert.deepEqual(worker.messages.slice(2), ["First follow-up"]);
  worker.finish("First evidence");
  await setImmediate();
  assert.equal(reports[2].subagent.task, "First follow-up");
  assert.equal(reports[2].report.text, "First evidence");
  assert.doesNotMatch(reports[2].content, /helper\.js|Desktop|published revision/);
  assert.equal(reports[2].attemptId, first.details.attemptId);
  assert.deepEqual(worker.messages.slice(2), ["First follow-up", "Second follow-up"]);
  worker.finish("Second evidence");
  await setImmediate();
  assert.equal(reports[3].report.text, "Second evidence");
  assert.equal(worker.messages.length, 4);
});

test("worker telemetry excludes transcript content and records an interrupted model response", async (t) => {
  const { worker, notices, reports, emit } = await setup(t);
  worker.onRecord({ type: "message_end", message: {
    role: "assistant", provider: "fixture", model: "selected", stopReason: "toolUse",
    content: [{ type: "text", text: "Authorization: Bearer private-fixture-token" }],
    usage: { input: 5, output: 3, cacheRead: 0, cacheWrite: 0, totalTokens: 8, cost: { total: 0.02 } },
  } });
  worker.onRecord({ type: "message_start", message: { role: "assistant" } });
  emit("agent_settled", { aborted: true });
  await setImmediate();
  const prefix = "armetiq-bench-worker-usage:";
  const [usage, interrupted] = notices.filter((line) => line.startsWith(prefix)).map((line) => JSON.parse(line.slice(prefix.length)));
  assert.deepEqual(usage, { workerId: "1", provider: "fixture", model: "selected", stopReason: "toolUse", input: 5, output: 3, cacheRead: 0, cacheWrite: 0, costUsd: 0.02 });
  assert.equal(interrupted.stopReason, "error");
  assert.equal(interrupted.input, undefined);
  assert.match(JSON.stringify(reports.at(-1)), /REDACTED/);
  assert.doesNotMatch(JSON.stringify({ notices, reports }), /private-fixture-token/);
});

test("stopping a paused worker does not launch its queued work or wake the orchestrator", async (t) => {
  const { worker, followUp, reports, emit } = await setup(t);
  await followUp("Check the other revision");
  worker.question("q1", "Which revision?");
  emit("agent_settled", { aborted: true });
  await setImmediate();
  assert.equal(worker.messages.length, 1);
  assert.equal(reports[1].report.status, "stopped");
  assert.match(reports[1].content, /Queued follow-ups: 1\. They were not run\./);
  assert.equal(reports[1].options.deliverAs, "nextTurn");
  assert.equal((await followUp("The published revision")).isError, true);
});

test("a disconnected worker reports its unrun follow-ups as failed, not stopped", async (t) => {
  const { worker, followUp, reports } = await setup(t);
  await followUp("Check the other revision");
  worker.close("Pi worker disconnected");
  await setImmediate();
  assert.equal(worker.messages.length, 1);
  assert.equal(reports[0].report.status, "failed");
  assert.match(reports[0].content, /Pi worker disconnected[\s\S]*Queued follow-ups: 1\. They were not run\./);
});

test("saturated providers queue before spawn, release on questions and skip cancelled work", async (t) => {
  const { execute, ctx, worker, emit, followUp } = await setup(t);
  for (let i = 2; i <= 6; i++) await execute(`Task ${i}`);
  assert.equal(workers.length, 3);
  ctx.model = { name: "Another model", provider: "other" };
  await execute("Other provider");
  await setImmediate();
  assert.match(workers[3].messages[0], /Other provider/);
  worker.question("q", "Which revision?");
  await setImmediate();
  assert.match(workers[4].messages[0], /Task 5/);
  await followUp("Latest");
  assert.equal(worker.messages.at(-1).value, "Latest");
  worker.finish("done");
  await setImmediate();
  assert.equal(workers.length, 5);
  emit("agent_settled", { aborted: true });
  await setImmediate();
  assert.equal(workers.length, 5);
});

test("idle eviction never replaces a worker's history or interrupts a resumed turn", async (t) => {
  const { worker, followUp, execute } = await setup(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  worker.finish("first");
  await setImmediate();
  await followUp("continue");
  await setImmediate();
  t.mock.timers.tick(15 * 60_000);
  assert.equal(worker.error, null);
  worker.finish("second");
  await setImmediate();
  for (let i = 0; i < 4; i++) {
    await execute(`task ${i}`);
    await setImmediate();
    workers[i].finish("done");
    await setImmediate();
  }
  assert.ok(worker.error);
  assert.equal((await followUp("unavailable")).isError, true);
  assert.equal(workers.length, 4);
  assert.equal(workers[0].error, null);
  t.mock.timers.tick(15 * 60_000);
  assert.ok(workers.every((item) => item.error));
});

test("a peer named in an open question survives idle expiry until it can answer", async (t) => {
  const { worker, followUp, execute } = await setup(t);
  await execute("Ask for evidence");
  await setImmediate();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  worker.finish("evidence");
  await setImmediate();
  workers[0].question("q", "Where is it?", "1");
  t.mock.timers.tick(15 * 60_000);
  assert.equal((await followUp("Question from subagent 2: Where is it?")).isError, undefined);
  await setImmediate();
  assert.equal(worker.messages.length, 2);
});

test("session shutdown discards pending work without publishing a late report", async (t) => {
  const { worker, followUp, reports, emit } = await setup(t);
  await followUp("Check the other revision");
  worker.finish("Completed right as the session closed");
  emit("session_shutdown");
  await setImmediate();
  assert.equal(worker.messages.length, 1);
  assert.deepEqual(reports, []);
  assert.equal((await followUp("No longer available")).isError, true);
});
