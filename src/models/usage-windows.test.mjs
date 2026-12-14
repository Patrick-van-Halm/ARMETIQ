import assert from "node:assert/strict";
import { test } from "node:test";
import { meterWindows } from "./usage-windows.ts";

const window = (label, usedPercent) => ({ label, usedPercent, resetsAt: null });
const claude = {
  provider: "claude-code",
  updatedAt: 1,
  plan: "max",
  balance: null,
  resets: [],
  windows: [
    window("5-hour limit", 40),
    window("Weekly · all models", 17),
    window("Weekly · Fable", 0),
  ],
};

test("a Fable model uses the Fable weekly limit", () => {
  const { session, weekly } = meterWindows(claude, "claude-fable-5-2");
  assert.equal(session?.label, "5-hour limit");
  assert.equal(weekly?.label, "Weekly · Fable");
});

test("other models use the weekly limit for all models", () => {
  assert.equal(
    meterWindows(claude, "claude-opus-5-5").weekly?.label,
    "Weekly · all models",
  );
});

test("Codex picks its base windows, not prefixed extra limits", () => {
  const codex = {
    ...claude,
    windows: [
      window("5-hour limit", 10),
      window("Weekly limit", 30),
      window("Spark · 5-hour limit", 90),
      window("Spark · Weekly limit", 95),
    ],
  };
  const { session, weekly } = meterWindows(codex, "gpt-6.2");
  assert.equal(session?.label, "5-hour limit");
  assert.equal(weekly?.label, "Weekly limit");
});

test("a provider without these windows shows its tightest one", () => {
  const other = {
    ...claude,
    windows: [window("Monthly limit", 20), window("Daily", 60)],
  };
  const { session, weekly } = meterWindows(other, undefined);
  assert.equal(session, undefined);
  assert.equal(weekly?.label, "Daily");
});
