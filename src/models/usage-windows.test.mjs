import assert from "node:assert/strict";
import { test } from "node:test";
import { agentUsageTargets, meterWindows, usageRows } from "./usage-windows.ts";

const window = (label, usedPercent, periodSeconds = null, scopeId = null) => ({
  label,
  usedPercent,
  resetsAt: null,
  periodSeconds,
  scope: scopeId ? { kind: "model", id: scopeId } : null,
});
const claude = {
  provider: "claude-code",
  updatedAt: 1,
  plan: "max",
  balance: null,
  resets: [],
  windows: [
    window("5-hour limit", 40, 18_000),
    window("Weekly · all models", 17, 604_800),
    window("Weekly · Fable", 0, 604_800, "fable"),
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
      window("Spark · 5-hour limit", 90, 18_000, "spark"),
      window("Spark · Weekly limit", 95, 604_800, "spark"),
      window("5-hour limit", 10, 18_000),
      window("Weekly limit", 30, 604_800),
    ],
  };
  const { session, weekly } = meterWindows(codex, "gpt-6.2");
  assert.equal(session?.label, "5-hour limit");
  assert.equal(weekly?.label, "Weekly limit");
  assert.equal(
    meterWindows(codex, "gpt-6.2-spark").weekly?.label,
    "Spark · Weekly limit",
  );
  assert.equal(
    meterWindows({ ...codex, windows: codex.windows.slice(0, 2) }, "gpt-6.2")
      .weekly,
    undefined,
  );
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

test("an agent lists each provider once, with helpers only when enabled", () => {
  const role = (provider, id, subagent) => ({
    provider,
    id,
    effort: "medium",
    speed: "default",
    ...(subagent && { subagent }),
  });
  const targets = agentUsageTargets({
    id: "a",
    name: "Team",
    orchestrator: role("openai-codex", "gpt-6.3", {
      ...role("claude-code", "claude-fable-5-2"),
      max: 2,
    }),
    cases: [
      {
        ...role("claude-code", "claude-opus-5-5"),
        name: "Review",
        description: "",
      },
      {
        ...role("openai-codex", "gpt-6.3"),
        name: "Fix",
        description: "",
        onQuota: {
          kind: "fallback",
          target: role("claude-code", "claude-opus-5-5"),
        },
      },
      {
        ...role("local", "fixture"),
        name: "Docs",
        description: "",
        onQuota: { kind: "wait" },
      },
      {
        ...role("local", "fixture"),
        name: "Test",
        description: "",
        onQuota: { kind: "fallback", target: role("gemini", "gemini-4") },
      },
    ],
  });
  assert.deepEqual(targets, [
    { provider: "openai-codex", modelIds: ["gpt-6.3"] },
    {
      provider: "claude-code",
      modelIds: ["claude-fable-5-2", "claude-opus-5-5"],
    },
    { provider: "local", modelIds: ["fixture"] },
    // Quota fallbacks count too, once each.
    { provider: "gemini", modelIds: ["gemini-4"] },
  ]);
  const { rows, weeklies, session, weekly } = usageRows(
    {
      "claude-code": claude,
      "openai-codex": {
        ...claude,
        provider: "openai-codex",
        windows: [window("Weekly limit", 90, 604_800)],
      },
    },
    targets,
  );
  // Both Claude weekly limits apply, so neither is hidden.
  assert.deepEqual(
    [...weeklies].map((w) => w.label),
    ["Weekly limit", "Weekly · Fable", "Weekly · all models"],
  );
  assert.equal(session?.label, "5-hour limit");
  assert.equal(weekly?.label, "Weekly limit");
  assert.equal(rows[2].reading, undefined);
  assert.equal(rows[3].reading, undefined);
});
