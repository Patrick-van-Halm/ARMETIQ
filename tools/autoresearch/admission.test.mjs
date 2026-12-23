import assert from "node:assert/strict";
import test from "node:test";
import { createAdmission } from "./admission.mjs";

function machine() {
  let at = 0;
  let total = 20_000;
  let idle = 0;
  let memory = 8;
  const admission = createAdmission({
    cpu: () => [{ times: { user: total - idle, idle, nice: 0, sys: 0, irq: 0 } }],
    freeMemory: () => memory * 1024 ** 3,
    now: () => at,
  });
  return {
    ...admission,
    memory: (freeGiB) => { memory = freeGiB; },
    tick(active, busyPercent = 25) {
      at += 1_000;
      total += 100;
      idle += 100 - busyPercent;
      return admission.sample(active);
    },
  };
}

test("starts one worker and grows gradually on spare CPU", () => {
  const host = machine();
  assert.deepEqual(host.sample(0), { limit: 1, load: 0, freeGiB: 8 });
  for (let limit = 1; limit <= 5; limit++) {
    assert.equal(host.tick(limit).limit, limit);
    assert.equal(host.tick(limit).limit, limit);
    assert.deepEqual(host.tick(limit), { limit: limit + 1, load: 0.25, freeGiB: 8 });
  }
});

test("isolated CPU spikes pause new admissions without ratcheting down the limit", () => {
  const host = machine();
  host.memory(14);
  host.sample(0);
  for (let step = 0; step < 3; step++) host.tick(1);
  assert.equal(host.sample(1).limit, 2);
  const spike = host.tick(2, 95);
  assert.equal(spike.limit, 0);
  assert.ok(Math.abs(spike.load - (0.25 + 0.25 + 0.95) / 3) < 0.001);
  assert.equal(host.sample(2).limit, 0);
  assert.equal(host.tick(2, 20).limit, 2);
  assert.equal(host.tick(2, 99).limit, 0);
  assert.equal(host.tick(2, 20).limit, 3);
  host.tick(3, 79);
  host.tick(3, 79);
  const hotSpike = host.tick(3, 99);
  assert.ok(hotSpike.load > 0.8);
  assert.equal(hotSpike.limit, 0);
  assert.equal(host.tick(3, 79).limit, 3);
});

test("sustained CPU pressure lowers concurrency and idle readings recover from zero", () => {
  const host = machine();
  host.sample(0);
  for (let step = 0; step < 3; step++) host.tick(1);
  assert.equal(host.tick(2, 90).limit, 2);
  assert.equal(host.tick(2, 90).limit, 2);
  assert.equal(host.tick(2, 90).limit, 1);
  assert.equal(host.tick(1, 90).limit, 0);
  assert.equal(host.sample(0).limit, 0);
  assert.equal(host.tick(0, 0).limit, 1);
});

test("low memory pauses admission even between CPU samples and recovers at one worker", () => {
  const host = machine();
  host.memory(3.5);
  assert.equal(host.sample(0).limit, 0);
  host.memory(4);
  assert.equal(host.sample(0).limit, 1);
  host.tick(1);
  host.tick(1);
  assert.equal(host.tick(1).limit, 2);
  host.memory(3.5);
  assert.deepEqual(host.sample(2), { limit: 0, load: 0.25, freeGiB: 3.5 });
  host.memory(4);
  assert.equal(host.sample(2).limit, 1);
});

test("a saturated ramp backs off when completion throughput falls", () => {
  const host = machine();
  host.sample(0);
  for (let step = 0; step < 3; step++) {
    host.completed();
    host.completed();
    host.tick(1);
  }
  assert.equal(host.sample(1).limit, 2);
  for (let step = 0; step < 3; step++) {
    host.completed();
    host.tick(2);
  }
  assert.equal(host.sample(2).limit, 1);
  for (let step = 0; step < 3; step++) {
    assert.equal(host.tick(1).limit, 1);
  }
});

test("a slowdown pauses even the last admission and retries after a cooldown", () => {
  const host = machine();
  assert.equal(host.sample(0).limit, 1);
  host.slow();
  assert.equal(host.sample(0).limit, 0);
  for (let step = 0; step < 5; step++) {
    assert.equal(host.tick(0).limit, 0);
  }
  assert.equal(host.tick(0).limit, 1);
});
