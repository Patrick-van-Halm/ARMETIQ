import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { initializeWorker, PiWorker, runPiWorker } from "../src-tauri/src/pi-rpc-worker.js";

test("a settled provider timeout reaches the caller without raw provider details", async (t) => {
  const worker = new PiWorker({
    executable: process.execPath,
    launch: { type: "start" },
    args: ["-e", `
      process.stdin.once("data", () => {
        console.log(JSON.stringify({ type: "message_end", message: {
          role: "assistant", content: [], stopReason: "error", errorMessage: "Request timed out: private details"
        } }));
        console.log(JSON.stringify({ type: "agent_settled" }));
      });
    `],
  });
  t.after(() => worker.close());
  await worker.settled();
  assert.throws(() => worker.answer(), { message: "The Pi worker's model request timed out." });
});

const fixture = {
  executable: process.execPath,
  launch: { type: "start" },
  args: ["-e", `
    const send = record => console.log(JSON.stringify(record));
    let task;
    function finish(stopReason, details = {}) {
      if (stopReason !== "aborted") send({ type: "message_end", message: {
        role: "assistant", stopReason, content: [{ type: "text", text: "worker result" }], ...details
      } });
      send({ type: "agent_settled", aborted: stopReason === "aborted" });
    }
    require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
      const { id, type, message } = JSON.parse(line);
      if (type === "get_state" && task !== "silent") {
        send({ type: "response", id, success: true, data: {
          isStreaming: task === "busy", isCompacting: false, pendingMessageCount: 0,
        } });
        send({ type: "fixture_health" });
      }
      if (type === "extension_ui_response") finish("stop");
      if (type !== "prompt") return;
      task = message;
      if (message === "lost-ack") {
        send({ type: "agent_start" });
        finish("stop");
        return;
      }
      if (message === "unacknowledged") {
        send({ type: "fixture_waiting" });
        return;
      }
      send({ type: "response", id, success: true });
      if (message === "dialog" || message === "busy") {
        if (message === "dialog") send({ type: "extension_ui_request", id: "dialog", method: "input" });
        send({ type: "fixture_waiting" });
        return;
      }
      if (message === "silent" || message === "lost-settlement") return;
      if (message === "quota") {
        finish("error", { errorMessage: "private provider details", armetiqQuota: { resetsAt: 123, secret: "private" } });
      } else finish(message);
    });
  `],
};

test("a reused worker cannot pass off an old or truncated answer as complete", async (t) => {
  const worker = new PiWorker(fixture);
  t.after(() => worker.close());
  assert.equal(await worker.prompt("stop"), "worker result");
  await assert.rejects(worker.prompt("aborted"), /aborted/);
  await assert.rejects(worker.prompt("length"), /incomplete.*worker result/is);
});

test("a silent stack setup fails before the assignment starts", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const run = runPiWorker({ ...fixture, model, effort: "low", message: "stop", signal: new AbortController().signal });
  t.mock.timers.tick(30_000);
  await assert.rejects(run, /timed out while starting/);
});

test("a worker that acknowledges a task but stops answering health checks fails the turn", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const worker = new PiWorker(fixture);
  t.after(() => worker.close());
  const ready = Promise.withResolvers();
  const run = worker.prompt("silent", ready.resolve);
  await ready.promise;
  t.mock.timers.tick(60_000);
  t.mock.timers.tick(30_000);
  await assert.rejects(run, /stopped responding/);
});

test("settlement completes a turn even when its prompt acknowledgement is lost", async (t) => {
  const worker = new PiWorker(fixture);
  t.after(() => worker.close());
  let ready = 0;
  assert.equal(await worker.prompt("lost-ack", () => ready++), "worker result");
  assert.equal(ready, 1);
  assert.equal(await worker.prompt("stop"), "worker result");
});

test("a responsive idle worker cannot strand an unacknowledged or unsettled turn", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const [task, reason] of [["unacknowledged", "acknowledging"], ["lost-settlement", "settling"]]) {
    const ready = Promise.withResolvers();
    const worker = new PiWorker({ ...fixture, onRecord({ type }) {
      if (type === "fixture_waiting") ready.resolve();
    } });
    t.after(() => worker.close());
    const failure = assert.rejects(worker.prompt(task, ready.resolve), new RegExp(`idle without ${reason} its task.*Check any changes`));
    await ready.promise;
    t.mock.timers.tick(60_000);
    await failure;
  }
});

test("health checks preserve busy turns and outstanding questions", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const task of ["busy", "dialog"]) {
    const waiting = Promise.withResolvers();
    const health = Promise.withResolvers();
    const worker = new PiWorker({ ...fixture, onRecord({ type }) {
      if (type === "fixture_waiting") waiting.resolve();
      if (type === "fixture_health") health.resolve();
    } });
    t.after(() => worker.close());
    const answer = worker.prompt(task);
    const success = assert.doesNotReject(async () => assert.equal(await answer, "worker result"));
    await waiting.promise;
    t.mock.timers.tick(60_000);
    await health.promise;
    worker.send({ type: "extension_ui_response", id: "dialog", value: "continue" });
    await success;
  }
});

test("quota errors preserve only the normalized reset marker", async (t) => {
  const worker = new PiWorker(fixture);
  t.after(() => worker.close());
  await assert.rejects(worker.prompt("quota"), (error) => {
    assert.equal(error.message, "The Pi worker reached the provider's usage limit.");
    assert.deepEqual(error.armetiqQuota, { resetsAt: 123 });
    return true;
  });
});

const model = { provider: "fixture", id: "model" };
const selectModel = { type: "set_model", provider: model.provider, modelId: model.id };
const readLevels = { type: "get_available_thinking_levels" };
const readState = { type: "get_state" };

function fakeWorker(respond) {
  const pending = new Set();
  const calls = [];
  const worker = {
    calls,
    error: null,
    request(command) {
      calls.push(command);
      if (worker.error) return Promise.reject(new Error(worker.error));
      const { promise, resolve, reject } = Promise.withResolvers();
      pending.add(reject);
      Promise.resolve().then(() => respond(command)).then(resolve, reject);
      return promise.finally(() => pending.delete(reject));
    },
    close(reason, killSignal) {
      worker.error = reason;
      worker.killSignal = killSignal;
      for (const reject of pending) reject(new Error(reason));
    },
  };
  return worker;
}

test("startup gates both reads on model selection and doesn't write the current fallback effort", async () => {
  const modelSelected = Promise.withResolvers();
  const levels = Promise.withResolvers();
  const worker = fakeWorker(({ type }) => {
    if (type === "set_model") return modelSelected.promise;
    if (type === "get_available_thinking_levels") return levels.promise;
    assert.equal(type, "get_state");
    return { model, thinkingLevel: "medium" };
  });
  const initialization = initializeWorker(worker, model, ["max", "medium"], false, new AbortController().signal);
  assert.deepEqual(worker.calls, [selectModel]);
  modelSelected.resolve();
  await setImmediate();
  assert.deepEqual(worker.calls, [selectModel, readLevels, readState]);
  levels.resolve({ levels: ["off", "medium"] });
  assert.equal(await initialization, "medium");
  assert.equal(worker.error, null);
});

test("strict startup rejects an advertised but ineffective reasoning effort", async () => {
  const worker = fakeWorker(({ type }) => {
    if (type === "get_available_thinking_levels") return { levels: ["off", "medium", "high"] };
    if (type === "get_state") return { model, thinkingLevel: "medium" };
  });
  await assert.rejects(initializeWorker(worker, model, ["high"], true, new AbortController().signal), /reasoning effort "high" is unavailable/);
  assert.deepEqual(worker.calls, [selectModel, readLevels, readState, { type: "set_thinking_level", level: "high" }, readState]);
  assert.match(worker.error, /No task was run/);
});

test("fallback effort does not allow running a different model", async () => {
  const worker = fakeWorker(({ type }) => {
    if (type === "get_available_thinking_levels") return { levels: ["medium"] };
    if (type === "get_state") return { model: { ...model, id: "unexpected" }, thinkingLevel: "medium" };
  });
  await assert.rejects(initializeWorker(worker, model, ["medium"], false, new AbortController().signal), /could not match the selected model/);
  assert.equal(worker.killSignal, "SIGKILL");
});

test("a model selection failure closes the worker without performing further setup", async () => {
  const worker = fakeWorker(() => { throw new Error("The Pi worker rejected set_model."); });
  await assert.rejects(initializeWorker(worker, model, ["high"], false, new AbortController().signal), /rejected set_model/);
  assert.deepEqual(worker.calls, [selectModel]);
  assert.match(worker.error, /rejected set_model/);
});

test("the startup deadline includes stall time after model selection", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const modelSelected = Promise.withResolvers();
  const stalled = Promise.withResolvers();
  const worker = fakeWorker(({ type }) => {
    if (type === "set_model") return modelSelected.promise;
    return stalled.promise;
  });
  const result = assert.rejects(initializeWorker(worker, model, [], false, new AbortController().signal), /timed out while starting/);
  t.mock.timers.tick(29_999);
  modelSelected.resolve();
  await setImmediate();
  assert.deepEqual(worker.calls, [selectModel, readLevels, readState]);
  assert.equal(worker.error, null);
  t.mock.timers.tick(1);
  await result;
  assert.equal(worker.killSignal, "SIGKILL");
});

test("abort closes a starting worker before more RPCs can run", async () => {
  const modelSelected = Promise.withResolvers();
  const controller = new AbortController();
  const worker = fakeWorker(() => modelSelected.promise);
  const result = assert.rejects(initializeWorker(worker, model, [], false, controller.signal), /stopped before it could start/);
  controller.abort();
  await result;
  modelSelected.resolve();
  assert.deepEqual(worker.calls, [selectModel]);
  assert.equal(worker.killSignal, "SIGKILL");
});
