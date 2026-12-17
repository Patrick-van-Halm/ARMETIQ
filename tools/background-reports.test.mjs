import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import { reportDelivery } from "../src-tauri/src/background-reports.js";

function setup(coalesce = true) {
  const handlers = new Map();
  const sent = [];
  const controller = new AbortController();
  let working = true;
  const deliver = reportDelivery({
    on: (name, handler) => handlers.set(name, handler),
    sendMessage: (message, options) => sent.push({ message, options }),
  }, { working: () => working, stopAll: () => {}, coalesce });
  const emit = (event, data) => handlers.get(event)(data);
  return {
    deliver: (content, status = "finished") => deliver({ content, status, details: { subagent: { id: content } } }),
    emit,
    finish: () => { working = false; },
    sent,
    turnEnd: () => handlers.get("turn_end")({ toolResults: [], entries: [] }, {
      hasPendingMessages: () => false,
      signal: controller.signal,
    }),
  };
}

const contents = (sent) => sent.map(({ message }) => message.content);

test("idle reports use the first completion's short window and start only one turn", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { deliver, sent } = setup();
  deliver("worker 1");
  t.mock.timers.tick(60);
  deliver("worker 2");
  assert.deepEqual(sent, []);
  t.mock.timers.tick(15);
  assert.deepEqual(contents(sent), ["worker 1", "worker 2"]);
  assert.deepEqual(sent.map(({ message }) => [message.customType, message.details.subagent.id]), [
    ["armetiq-subagent", "worker 1"], ["armetiq-subagent", "worker 2"],
  ]);
  assert.deepEqual(sent.map(({ options }) => options.triggerTurn), [false, true]);
});

test("the final worker wakes an already waiting turn without waiting for the timer", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { deliver, emit, finish, sent, turnEnd } = setup();
  emit("agent_start");
  const waiting = turnEnd();
  deliver("worker 1");
  finish();
  deliver("worker 2");
  const result = await Promise.race([waiting, setImmediate()]);
  assert.equal(result?.continue, true);
  assert.deepEqual(result.entries.map(({ content }) => content), ["worker 1", "worker 2"]);
  t.mock.timers.tick(100);
  assert.equal(await turnEnd(), undefined);
  assert.deepEqual(sent, []);
});

test("blocking questions and failures bypass the window without losing earlier reports", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const status of ["waiting", "failed"]) {
    const { deliver, sent } = setup();
    deliver("completed worker");
    deliver("urgent worker", status);
    assert.deepEqual(contents(sent), ["completed worker", "urgent worker"]);
    assert.deepEqual(sent.map(({ options }) => options.triggerTurn), [false, true]);
    t.mock.timers.tick(100);
    assert.equal(sent.length, 2);
  }
});

test("a busy turn takes reports in order at its next boundary", async () => {
  const { deliver, emit, sent, turnEnd } = setup();
  emit("agent_start");
  deliver("worker 1");
  deliver("worker 2");
  const result = await turnEnd();
  assert.equal(result.continue, true);
  assert.deepEqual(result.entries.map(({ content }) => content), ["worker 1", "worker 2"]);
  assert.deepEqual(sent, []);
});

test("shutdown stores buffered reports without starting a turn or leaving a timer", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { deliver, emit, sent } = setup();
  deliver("completed worker");
  emit("session_shutdown");
  deliver("late worker", "failed");
  t.mock.timers.tick(100);
  assert.deepEqual(contents(sent), ["completed worker"]);
  assert.deepEqual(sent[0].options, { triggerTurn: false });
});

test("other consumers still wake immediately while stopped reports wait for the next turn", () => {
  const { deliver, sent } = setup(false);
  deliver("completed worker");
  deliver("stopped worker", "stopped");
  assert.deepEqual(contents(sent), ["completed worker", "stopped worker"]);
  assert.deepEqual(sent.map(({ options }) => options), [{ triggerTurn: true }, { deliverAs: "nextTurn" }]);
});
