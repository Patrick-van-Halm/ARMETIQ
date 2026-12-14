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
  export const workers = [];
  export class PiWorker {
    error = null;
    messages = [];
    constructor({ onRecord }) {
      this.onRecord = onRecord;
      workers.push(this);
    }
    async request({ type, message }) {
      if (type === "prompt") this.messages.push(message);
    }
    settled() {
      this.turn = Promise.withResolvers();
      return this.turn.promise;
    }
    answer() { return this.text; }
    finish(text) {
      this.text = text;
      this.turn.resolve();
    }
    send(response) { this.messages.push(response); }
    question(id, question) {
      this.onRecord({ type: "extension_ui_request", method: "input", id, title: "armetiq-subagent-question:" + JSON.stringify({ question }) });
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

async function setup(t) {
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
  const ctx = { cwd: dir, model: { name: "Fixture" }, modelRegistry: { getAvailable: () => [] }, ui: { notify: (message) => notices.push(message) } };
  const emit = (event, data) => handlers.get(event)?.(data, ctx);
  t.after(async () => {
    emit("session_shutdown");
    previous.forEach(apply);
    await rm(dir, { recursive: true, force: true });
  });
  Object.entries(config).forEach(apply);
  await Promise.all([writeFile(config.ARMETIQ_SUBAGENT_ARGS, "[]"), writeFile(config.ARMETIQ_SUBAGENT_FILE, '{"enabled":true}')]);
  await registerSubagent({
    on: (event, listener) => handlers.set(event, listener),
    registerTool: (registration) => { tool = registration; },
    getThinkingLevel: () => "off",
    sendMessage: ({ content, details }, options) => reports.push({ content, ...details, options }),
  });
  const execute = (task, id) => tool.execute(task, { task, id }, undefined, undefined, ctx);
  const { details: { subagent: { id } } } = await execute("Initial assignment");
  return { worker: workers.pop(), followUp: (task) => execute(task, id), reports, notices, emit };
}

test("busy follow-ups start once in order, after the current assignment and any questions", async (t) => {
  const { worker, followUp, reports } = await setup(t);
  const [first, second] = await Promise.all([followUp("First follow-up"), followUp("Second follow-up")]);
  for (const accepted of [first, second]) {
    assert.equal(accepted.isError, undefined);
    assert.equal(accepted.details.action, "followed-up");
    assert.match(accepted.content[0].text, /automatically/);
  }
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
  assert.equal(reports[1].attemptId, answer.details.attemptId);
  assert.deepEqual(worker.messages.slice(2), ["First follow-up"]);
  worker.finish("First evidence");
  await setImmediate();
  assert.equal(reports[2].subagent.task, "First follow-up");
  assert.equal(reports[2].report.text, "First evidence");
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
