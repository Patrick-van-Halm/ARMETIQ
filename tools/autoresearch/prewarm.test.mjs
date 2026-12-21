import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { runPairs } from "./prewarm.mjs";

test("both startups finish before serial prompts, including an odd final job", async () => {
  const events = [];
  await runPairs([0, 1, 2], async (job, index, wait) => {
    assert.equal(job, index);
    events.push(`start${job}`);
    if (job === 1) await setImmediate();
    events.push(`ready${job}`);
    assert.ok(await wait());
    events.push(`prompt${job}`);
    await setImmediate();
    events.push(`graded${job}`);
  });
  assert.deepEqual(events, ["start0", "ready0", "start1", "ready1", "prompt0", "graded0", "prompt1", "graded1",
    "start2", "ready2", "prompt2", "graded2"]);
});

for (const stage of ["startup", "budget"]) {
  test(`${stage} failure drains both workers without releasing the next prompt`, async () => {
    const prompted = [];
    const closed = [];
    await assert.rejects(runPairs([0, 1, 2], async (job, _, wait) => {
      try {
        if (job === 1 && stage === "startup") throw new Error(stage);
        if (await wait()) {
          prompted.push(job);
          throw new Error(stage);
        }
      } finally {
        await setImmediate();
        closed.push(job);
      }
    }), { message: stage });
    assert.deepEqual(prompted, stage === "startup" ? [] : [0]);
    assert.deepEqual(closed.sort(), [0, 1]);
  });
}
