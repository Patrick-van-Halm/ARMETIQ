// Set ARMETIQ_PI_NODE to the SDK installation described in autoresearch/program.md.
// Default: no provider calls. See compaction-trial.mjs for --plan and --live.
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import modelContext from "../src-tauri/src/model-context.js";

const mode = process.argv[2];
if (mode === "--report") {
  const { replayReport } = await import("./compaction-trial.mjs");
  const paths = process.argv.slice(3);
  assert.ok(paths.length, "Provide replay report paths");
  console.log(JSON.stringify(paths.map(replayReport), null, 2));
} else if (mode === "--compare") {
  const { compareTrials } = await import("./compaction-trial.mjs");
  const comparison = await compareTrials(process.argv[3], process.argv[4]);
  console.log(JSON.stringify(comparison, null, 2));
  process.exitCode = comparison.decision === "keep" ? 0 : 1;
} else {
  await runBenchmark();
}

async function runBenchmark() {
  const trial = mode === "--live" || mode === "--plan";
  const root = process.env.ARMETIQ_PI_NODE ?? (trial ? undefined : mode);
  if (!root) throw new Error("Provide an ARMETIQ_PI_NODE SDK directory");
  const core = pathToFileURL(join(root, "node_modules/@earendil-works/pi-coding-agent/dist/core/"));
  const { SessionManager } = await import(new URL("session-manager.js", core));
  const { compact, prepareCompaction, DEFAULT_COMPACTION_SETTINGS } = await import(new URL("compaction/compaction.js", core));
  const hooks = new Map();
  modelContext({ on: (name, handler) => hooks.set(name, handler), registerCommand() {} });
  const before = hooks.get("session_before_compact");
  const sdk = { root, before, contextHook: hooks.get("context"), SessionManager, prepareCompaction, compact, settings: DEFAULT_COMPACTION_SETTINGS };
  if (!trial) return measureGrowth(sdk);
  const { runCompactionTrial } = await import("./compaction-trial.mjs");
  await runCompactionTrial({ ...sdk, args: process.argv.slice(2) });
}

async function measureGrowth({ before, SessionManager, prepareCompaction, compact, settings }) {
  const model = { id: "fixture", provider: "offline", reasoning: false };
  const reply = { role: "assistant", content: [{ type: "text", text: "s".repeat(2000) }], stopReason: "stop" };

  async function measure(session, enabled) {
    const start = performance.now();
    const branchEntries = session.getBranch();
    const preparation = prepareCompaction(branchEntries, settings);
    const prepared = performance.now();
    if (enabled) before({ preparation, branchEntries });
    const ready = performance.now();
    const requests = [];
    const stream = (_, context) => {
      requests.push(context);
      return { result: () => reply };
    };
    const result = await compact(preparation, model, "offline", undefined, undefined, undefined, undefined, stream);
    const finished = performance.now();
    return { result, calls: requests.length, requestChars: JSON.stringify(requests).length,
      prepareMs: prepared - start, hookMs: ready - prepared, generateMs: finished - ready };
  }

  const rows = [];
  for (const enabled of [false, true]) {
    const session = SessionManager.inMemory();
    session.appendMessage({ role: "user", content: "Inspect the files", timestamp: 0 });
    for (let round = 1; round <= 100; round++) {
      for (let i = 0; i < 100; i++) {
        const id = `${round}-${i}`;
        const path = `src/features/component-${id}.ts`;
        session.appendMessage({ role: "assistant", content: [{ type: "toolCall", name: "read", arguments: { path }, id }],
          stopReason: "toolUse", timestamp: 1 });
        session.appendMessage({ role: "toolResult", toolCallId: id, toolName: "read", content: [{ type: "text", text: "x".repeat(2000) }], timestamp: 2 });
      }
      const sample = [2, 10, 25, 50, 100].includes(round);
      const runs = [];
      for (let i = 0; i < (sample ? 15 : 1); i++) runs.push(await measure(session, enabled));
      const { result, calls, requestChars } = runs[0];
      if (enabled) assert.ok(result.summary.length < 6200);
      if (sample) {
        const median = (key) => Number(runs.map((r) => r[key]).sort((a, b) => a - b)[7].toFixed(3));
        rows.push({ enabled, round, entries: session.getEntryCount(), calls, requestChars, savedChars: result.summary.length,
          prepareMs: median("prepareMs"), hookMs: median("hookMs"), offlineGenerateMs: median("generateMs") });
      }
      session.appendCompaction(result.summary, result.firstKeptEntryId, result.tokensBefore, result.details);
    }
  }
  console.table(rows);
}
