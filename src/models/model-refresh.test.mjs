import assert from "node:assert/strict";
import { test } from "node:test";
import {
  afterModelRefresh,
  queueProviderRead,
  refreshModelsInBackground,
  setModelRefresher,
} from "./model-refresh.ts";

test("opening pickers shares one refresh, and waiting requests run after it", async () => {
  let calls = 0;
  let finish;
  const unregister = setModelRefresher(() => {
    calls += 1;
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  refreshModelsInBackground();
  refreshModelsInBackground();
  assert.equal(calls, 1);
  let waited = false;
  const waiting = afterModelRefresh().then(() => {
    waited = true;
  });
  await Promise.resolve();
  assert.equal(waited, false);
  finish();
  await waiting;
  assert.equal(waited, true);
  unregister();
});

test("a failed catalog read releases the engine before the usage request", async () => {
  const calls = [];
  const first = queueProviderRead(async () => {
    calls.push("catalog");
    await Promise.resolve();
    calls.push("failed");
    throw new Error("offline");
  });
  const next = queueProviderRead(async () => calls.push("usage"));
  await assert.rejects(first, /offline/);
  await next;
  assert.deepEqual(calls, ["catalog", "failed", "usage"]);
});

test("a busy session skips the refresh, and a failed one allows the next", async () => {
  let calls = 0;
  let result = null;
  const unregister = setModelRefresher(() => {
    calls += 1;
    return result;
  });
  refreshModelsInBackground();
  result = Promise.reject(new Error("offline"));
  refreshModelsInBackground();
  await afterModelRefresh();
  result = Promise.resolve();
  refreshModelsInBackground();
  await afterModelRefresh();
  assert.equal(calls, 3);
  unregister();
});
