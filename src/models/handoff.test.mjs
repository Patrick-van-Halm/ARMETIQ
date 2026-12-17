import assert from "node:assert/strict";
import { test } from "node:test";
import { needsCompaction } from "./handoff.ts";

const next = { kind: "model", provider: "local", id: "small" };
const remote = { provider: "remote", id: "small" };
const settings = {
  active: { provider: "local", id: "large" },
  models: [
    { ...next, contextWindow: 128_000, contextLimit: 64_000 },
    { ...remote, contextWindow: 128_000 },
  ],
  agents: [{ id: "review", orchestrator: remote }],
};

test("same-provider switches use the destination's saved limit and reserve reply space", () => {
  assert.equal(needsCompaction(settings, next, 10_000), false);
  assert.equal(needsCompaction(settings, next, 50_000), true);
});

test("remote agents replay history unless it exceeds their model's budget", () => {
  const agent = { kind: "agent", id: "review" };
  assert.equal(needsCompaction(settings, agent, null), false);
  assert.equal(needsCompaction(settings, agent, 50_000), false);
  assert.equal(needsCompaction(settings, agent, 130_000), true);
});
