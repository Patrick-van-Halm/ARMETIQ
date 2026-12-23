import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createInferenceBridge, inferenceTitle } from "./inference.mjs";
import { createJournal, reconcileJournal } from "./receipts.mjs";

function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), "receipt-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "requests.jsonl");
}

const usage = { input: 5, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 6,
  cost: { input: 0.000005, output: 0.000005, cacheRead: 0, cacheWrite: 0, total: 0.00001 } };

test("recovery keeps unfinished and uncertain requests held and rejects duplicate settlement", t => {
  const path = temporary(t);
  const reserve = createJournal(path);
  reserve(0, 2.63, 8192);
  reserve(1, 2.63, 8192)(undefined, 200, "stream");
  reserve(2, 2.62, 8000)(usage, 200);
  assert.deepEqual(reconcileJournal(path), { requests: 3, costUsd: 0.00001, heldUsd: 5.26 });
  assert.throws(() => createJournal(path), { code: "EEXIST" });
  appendFileSync(path, `${readFileSync(path, "utf8").trim().split("\n").at(-1)}\n`);
  assert.throws(() => reconcileJournal(path), /Invalid receipt journal/);
});

test("wire cap determines admission; a failed answer with usage is charged but not graded", async t => {
  const path = temporary(t);
  const journal = createJournal(path);
  const send = t.mock.method(globalThis, "fetch", async () => {
    assert.deepEqual(reconcileJournal(path), { requests: 1, costUsd: 0, heldUsd: 2.62 });
    return new Response("synthetic");
  });
  async function run(limit, maxCostUsd, writer = journal) {
    const bridge = createInferenceBridge({ model: { contextWindow: 500000, cost: { input: 2, output: 7.5, cacheRead: 0.1, cacheWrite: 2.5 } },
      apiKey: "private-token", maxCostUsd, useSdkPricing: true, journal: writer, slot: 1,
      streamSimple: (_, __, options) => ({ result: async () => {
        options.onPayload({ model: "gpt-6.1-terra", store: false, stream: true, max_output_tokens: limit });
        await options.fetch("https://chatgpt.com/backend-api/codex/responses", { method: "POST" });
        return { role: "assistant", stopReason: "error", usage, content: [] };
      } }),
    });
    const result = await bridge.reply({ type: "extension_ui_request", method: "input", title: inferenceTitle,
      placeholder: JSON.stringify({ messages: [{ role: "user", content: "private-prompt" }] }) });
    assert.equal(JSON.parse(result.value).ok, false);
    assert.equal(bridge.stats().completed, 0);
  }
  await run(16, 2.2699026);
  await run(8192, 2.62);
  await run(8000, 2.62, () => { throw new Error("disk full"); });
  assert.equal(send.mock.callCount(), 0);
  await run(8000, 2.62);
  assert.equal(send.mock.callCount(), 1);
  assert.deepEqual(reconcileJournal(path), { requests: 1, costUsd: 0.00001, heldUsd: 0 });
  assert.doesNotMatch(readFileSync(path, "utf8"), /private-|synthetic/);
});
