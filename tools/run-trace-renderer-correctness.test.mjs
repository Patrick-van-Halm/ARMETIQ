import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { extname } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { setImmediate } from "node:timers/promises";

// Match Vite's extensionless source imports while running the renderer in Node.
const imports = registerHooks({
  resolve(specifier, context, next) {
    return next(
      specifier.startsWith(".") && !extname(specifier) && context.parentURL?.includes("/src/")
        ? `${specifier}.ts`
        : specifier,
      context,
    );
  },
});
const native = {};
globalThis.window = {
  addEventListener() {},
  __TAURI_INTERNALS__: {
    async invoke(command, args) {
      return native[command]?.(args);
    },
  },
};
const trace = await import("../src/engine/run-trace.ts");
const { loadTraces } = await import("../src/engine/run-trace-store.ts");
const { applyEvent } = await import("../src/engine/pi-session-events.ts");
const { canChangeSession, canCompose, emptySession, initial, sessionView } = await import("../src/engine/pi-workspace-state.ts");
const { summarizeSession } = await import("../src/engine/pi-compaction.ts");
imports.deregister();
trace.initializeTracePreference();

let sessionId;
beforeEach(() => {
  sessionId = crypto.randomUUID();
  void trace.setTraceEnabled(true);
});
afterEach(async () => {
  await trace.setTraceEnabled(false);
  for (const command of Object.keys(native)) delete native[command];
});

function prompt(images = 0) {
  trace.markTracePrompt(sessionId, { source: "draft", images, chars: 1 });
}

function emit(type, fields) {
  trace.recordTraceEvent(sessionId, { type, ...fields });
}

test("opt-out clears after the in-flight append and before writing opted-in data", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const operations = [];
  const firstWrite = Promise.withResolvers();
  native.append_session_telemetry = async ({ rows }) => {
    operations.push(["append", rows.map(({ name }) => name)]);
    if (operations.length === 1) return firstWrite.promise;
    return true;
  };
  native.clear_session_telemetry = () => operations.push(["clear"]);

  prompt();
  t.mock.timers.tick(250);
  await setImmediate();
  assert.deepEqual(operations, [["append", ["Run"]]]);

  emit("agent_start");
  t.mock.timers.tick(250); // Queue an old flush while the first write is blocked.
  void trace.setTraceEnabled(false);
  void trace.setTraceEnabled(true);
  emit("host_ready");
  t.mock.timers.tick(250);
  await setImmediate();
  assert.deepEqual(operations, [["append", ["Run"]]]);

  firstWrite.resolve(true);
  await setImmediate();
  assert.deepEqual(operations, [["append", ["Run"]], ["clear"], ["append", ["Engine ready"]]]);
});

test("reports a failed deletion and can retry without re-enabling telemetry", async () => {
  native.clear_session_telemetry = () => { throw new Error("fixture deletion failure"); };
  await assert.rejects(trace.setTraceEnabled(false), /fixture deletion failure/);
  assert.equal(trace.getTraceEnabled(), false);
  native.clear_session_telemetry = () => undefined;
  await trace.setTraceEnabled(false);
  assert.equal(trace.getTraceEnabled(), false);
});

test("retries persistence after a missing transcript without another renderer event", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const writes = [];
  native.append_session_telemetry = ({ rows }) => {
    writes.push(rows);
    return writes.length > 1;
  };
  prompt();
  t.mock.timers.tick(250);
  await setImmediate();
  assert.equal(writes.length, 1);
  t.mock.timers.tick(5_000);
  await setImmediate();
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[1], writes[0]);
  t.mock.timers.tick(5_000);
  await setImmediate();
  assert.equal(writes.length, 2);
});

test("manual compaction follows the chat without locking navigation or the next composer", async () => {
  const ready = { ...initial, listener: "ready", modelSettings: { active: { id: "model" } },
    session: { id: sessionId, processId: "first", connected: true, ready: true }, items: [{ kind: "message" }] };
  let first = ready;
  const selection = { kind: "model", provider: "fixture", id: "smaller" };
  await summarizeSession(first, (id, reduce) => {
    assert.equal(id, "first");
    first = reduce(first);
  }, selection);
  assert.ok(canChangeSession(first));
  assert.equal(canCompose(first), false);
  const background = sessionView(first);
  const second = { ...first, ...sessionView(ready), session: { ...ready.session, id: "other", processId: "second" } };
  assert.ok(canCompose(second));
  assert.equal(second.afterCompact, null);
  const response = { type: "response", command: "compact" };
  const finished = applyEvent(background, { ...response, success: true }, false);
  assert.equal(finished.compacting, false);
  assert.deepEqual(finished.afterCompact, selection);
  const failed = applyEvent(background, { ...response, success: false }, false);
  assert.equal(failed.afterCompact, null);
  assert.ok(canCompose({ ...second, ...failed }));
});

test("engine exit and restart end standalone compaction", () => {
  emit("compaction_start");
  emit("host_exit");
  emit("compaction_start");
  emit("host_engine_restarted");
  const compactions = trace.getTrace(sessionId).filter(({ name }) => name === "Compaction");
  assert.deepEqual(compactions.map(({ status }) => status), ["error", "aborted"]);
});

test("a rejected abort does not attribute normal completion to the Stop button", () => {
  prompt();
  trace.markTraceStop(sessionId);
  emit("response", { command: "abort", success: false });
  emit("agent_settled");
  const [run] = trace.getTrace(sessionId);
  assert.equal(run.status, "completed");
  assert.equal(run.meta.stoppedByUser, undefined);
  assert.equal(run.meta.stopMs, undefined);
});

test("a reloaded model error keeps its specific event name", async () => {
  prompt();
  emit("message_end", { message: { role: "assistant", stopReason: "error" } });
  native.load_session_telemetry = () => [{ sessionId, rows: trace.getTrace(sessionId) }];
  const [stored] = await loadTraces();
  assert.ok(stored.rows.some(({ name, status }) => name === "Model response failed" && status === "error"));
});

test("ACP replies record turn usage, not context occupancy, and survive reload", async () => {
  prompt();
  const occupancy = { input: 90_000, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 90_000, cost: { total: 0 } };
  const reply = (usage) => emit("message_end", { message: { role: "assistant", stopReason: "stop", usage } });
  reply({ ...occupancy, armetiqTurnUsage: null, armetiqIntermediate: true, armetiqContinuation: "continued" });
  reply({ ...occupancy, armetiqTurnUsage: { input: 12, output: 3, cacheRead: 40, cacheWrite: 1 }, armetiqContinuation: "no-secret" });
  reply({ ...occupancy, input: 7, armetiqContinuation: undefined });
  native.load_session_telemetry = () => [{ sessionId, rows: trace.getTrace(sessionId) }];
  const [stored] = await loadTraces();
  const models = stored.rows.filter(({ kind }) => kind === "model");
  assert.deepEqual(models.map(({ usage }) => usage), [
    undefined,
    { input: 12, output: 3, cacheRead: 40, cacheWrite: 1 },
    { input: 7, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 90_000, cost: 0 },
  ]);
  assert.equal(models[0].meta.intermediate, true);
  assert.equal(models[0].meta.continuation, "continued");
  assert.equal(models[1].meta.continuation, undefined);
});

test("worker lifecycle survives the delegation receipt but not the engine exit", () => {
  prompt();
  const toolCallId = "private-rpc-id";
  emit("tool_execution_start", { toolName: "subagent", toolCallId });
  emit("tool_execution_end", { toolName: "subagent", toolCallId });
  let view = { ...emptySession, session: { id: sessionId, connected: true } };
  const queuedAt = Date.now() + 60_000; // remote host has its own wall clock
  const event = { type: "extension_ui_request", method: "notify", message: `armetiq-subagent:${JSON.stringify({
    id: "1", model: "fixture", transcript: [], task: "private-trace-note", callId: toolCallId,
    attemptId: crypto.randomUUID(), queuedAt, startedAt: queuedAt + 5, updatedAt: queuedAt + 10,
    status: "working", usage: { input: 5, output: 2, costUsd: 0.1 },
  })}` };
  emit(event.type, event);
  view = applyEvent(view, event, true);
  const exit = { type: "host_exit" };
  trace.recordTraceViewEvent(view, applyEvent(view, exit, true), exit, undefined, Date.now());
  const rows = trace.getTrace(sessionId);
  const worker = rows.find(({ kind }) => kind === "worker");
  assert.equal(worker.toolId, rows.find(({ kind }) => kind === "tool").id);
  assert.equal(worker.status, "aborted");
  assert.equal(worker.meta.workerQueueMs, 5);
  assert.deepEqual(worker.usage, { input: 5, output: 2, cost: 0.1 });
  assert.doesNotMatch(JSON.stringify(rows), /private-rpc-id|private-trace-note/);
  assert.equal(applyEvent(view, exit, true).subagents[0].status, "Interrupted");
});

test("handled prompt telemetry follows whether the transcript reducer accepted it", () => {
  const event = { type: "response", command: "prompt", success: true, data: { disposition: "handled" } };
  for (const images of [[], [{}]]) {
    prompt(images.length);
    const before = {
      ...emptySession,
      session: { id: sessionId, connected: true },
      run: { prompt: "a", firstItem: 0, images },
    };
    const after = applyEvent(before, event, true);
    assert.equal(after.run, null);
    assert.equal(Boolean(after.error), Boolean(images.length));
    trace.recordTraceViewEvent(before, after, event, undefined, Date.now());
  }
  assert.deepEqual(
    trace.getTrace(sessionId).filter(({ kind }) => kind === "run").map(({ status }) => status),
    ["completed", "error"],
  );
});
