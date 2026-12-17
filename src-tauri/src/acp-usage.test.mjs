import assert from "node:assert/strict";
import { test } from "node:test";
import { fingerprint, transcriptReplayReason } from "./acp-transcript.js";
import { applyTurnUsage } from "./acp-usage.js";

const occupancy = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 85 };

test("ACP turn usage keeps aggregate reads even when Pi needs the occupancy fallback", () => {
  const usage = { ...occupancy };
  applyTurnUsage(usage, { inputTokens: 20, outputTokens: 4, cachedReadTokens: 90, cachedWriteTokens: 6 }, 100);
  assert.deepEqual(usage, {
    ...occupancy,
    input: 85,
    armetiqTurnUsage: { input: 20, output: 4, cacheRead: 90, cacheWrite: 6 },
  });
});

test("ACP occupancy and incomplete reports do not become complete turn totals", () => {
  const missing = { ...occupancy };
  applyTurnUsage(missing, undefined, 100);
  assert.deepEqual(missing, { ...occupancy, input: 85, armetiqTurnUsage: null });

  const partial = { ...occupancy };
  applyTurnUsage(partial, { inputTokens: 20, outputTokens: 4, cachedReadTokens: 0 }, 100);
  assert.deepEqual(partial, { ...occupancy, input: 20, output: 4, armetiqTurnUsage: null });
});

test("rewriting an already seen ACP transcript emits a reason without its contents", () => {
  const prior = { role: "user", timestamp: 1, content: "original text" };
  const next = { role: "user", timestamp: 2, content: "next question" };
  const seen = [fingerprint(prior)];
  assert.equal(transcriptReplayReason(seen, [prior, next], 1), null);
  assert.equal(transcriptReplayReason(seen, [{ ...prior, content: "private rewritten text" }, next], 1), "transcript-changed");
});
