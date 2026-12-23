import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { finalist, regressionGuard, screen } from "./screening.mjs";

function fixed(limit) {
  return { sample: () => ({ limit, freeGiB: 8 }), completed() {}, slow() {} };
}

test("a case can still tie until the remaining rounds cannot recover the loss", () => {
  const guard = regressionGuard({ cases: { a: { correct: 3, passed: 2 }, b: { correct: 2, passed: 2 } } });
  const miss = { case: "a", correct: true, passed: false };
  assert.equal(guard(miss), undefined);
  assert.equal(guard({ case: "b", correct: false, passed: false }), undefined);
  assert.deepEqual(guard(miss), { case: "a", metric: "passed", maximum: 1, incumbent: 2 });
  assert.equal(guard({ case: "b", correct: false, passed: false }).metric, "correct");
  assert.equal(regressionGuard()(miss), undefined);
});

test("early rejection releases prestaged workers without granting another inference permit", async () => {
  const staged = Promise.withResolvers();
  const starts = [], calls = [], closed = [];
  const result = await screen(6, async (i, wait) => {
    starts.push(i);
    if (i === 1) staged.resolve();
    try {
      await wait();
      calls.push(i);
      await staged.promise;
      return { case: "lost" };
    } finally {
      closed.push(i);
    }
  }, fixed(1), 1);
  assert.deepEqual(starts, [0, 1]);
  assert.deepEqual(calls, [0]);
  assert.deepEqual(closed.sort(), starts);
  assert.equal(result.rejection.case, "lost");
});

test("a late failure beats rejection and all admitted workers drain", async () => {
  const both = Promise.withResolvers();
  const closed = [];
  await assert.rejects(screen(5, async (i, wait) => {
    try {
      await wait();
      if (i === 0) {
        await both.promise;
        return { case: "lost" };
      }
      both.resolve();
      await setImmediate();
      throw new Error("receipt mismatch");
    } finally {
      closed.push(i);
    }
  }, fixed(2), 1), /receipt mismatch/);
  assert.ok(closed.includes(0) && closed.includes(1));
  assert.ok(closed.length <= 3);
});

test("admission recovers from memory pressure and dispatches each slot once", async () => {
  let samples = 0;
  const admission = { ...fixed(2), sample: () => ({ limit: ++samples <= 2 ? 0 : 2, freeGiB: 5 }) };
  const slots = [];
  await screen(6, async (i, wait) => {
    assert.ok(samples > 2);
    await wait();
    slots.push(i);
  }, admission, 1);
  assert.deepEqual(slots.sort(), [0, 1, 2, 3, 4, 5]);
});

test("serial confirmation requires the original and the last retained screening hash", () => {
  const baseline = { decision: "baseline", extensionHash: "original" };
  const winner = { decision: "keep", extensionHash: "winner" };
  const history = [baseline, winner, { decision: "discard", extensionHash: "other" }];
  assert.equal(finalist(history, []), baseline);
  assert.equal(finalist(history, [baseline]), winner);
  assert.throws(() => finalist(history, [{ ...baseline, extensionHash: "other" }]), /original serial baseline/);
  assert.throws(() => finalist([baseline], []), /retain/);
});
