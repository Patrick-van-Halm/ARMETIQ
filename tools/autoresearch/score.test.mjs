import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { measure, measureScreen, decide } from "./score.mjs";
import { inventory, jobsFor, packs } from "./catalog.mjs";

function batch(split = "dev") {
  const identity = { model: "test/model", datasetVersion: "1" };
  const records = [{ type: "summary", ...identity, parallelism: 1, rounds: 3,
    configuration: { pack: "core", extensionHash: "fixture", datasetAndGraderHash: "fixed" } }];
  for (const [suite, ids] of Object.entries(inventory("core")[split])) {
    for (const id of ids) {
      for (let round = 1; round <= 3; round++) {
        const stack = suite === "stack";
        records.push({ type: "run", ...identity, suite, case: id, round, split, variant: stack ? "current" : "production",
          promptStarted: true, promptMs: 100, correct: true, passed: true, parentUsageComplete: true,
          usage: { input: 60, output: 10, cacheRead: 20, cacheWrite: 10, costUsd: 0 }, agentTokens: stack ? 150 : 100, costUsd: 0,
          ...(stack && { stackUsageComplete: true, stackUsage: [{ input: 5, output: 5, cacheRead: 40, cacheWrite: 0, costUsd: 0 }] }) });
      }
    }
  }
  return records;
}

const cli = fileURLToPath(new URL("./run.mjs", import.meta.url));

test("each task belongs to one split and one full-suite pack, with no duplicate attempts", () => {
  const seen = new Set();
  for (const split of ["dev", "holdout"]) {
    const ids = Object.values(inventory()[split]).flat();
    const packed = packs.filter(name => !["all", "core", "research"].includes(name))
      .flatMap(name => Object.values(inventory(name)[split]).flat());
    assert.deepEqual(packed.sort(), ids.sort());
    const research = Object.values(inventory("research")[split]).flat();
    assert.deepEqual(research, ["awk", "tcl", "fsharp"].flatMap(name => inventory(name)[split][name]));
    for (const id of ids) {
      assert.ok(!seen.has(id), `Repeated case: ${id}`);
      seen.add(id);
    }
    const jobs = jobsFor(split, "all");
    assert.equal(new Set(jobs.map(job => `${job.case}/${job.round}`)).size, ids.length * 3);
  }
  const rows = batch();
  rows[0].configuration.pack = "all";
  assert.throws(() => measure("dev", rows), /Missing attempts/);
});

test("an offline plan cannot start paid jobs without reviewed bounds", t => {
  const dir = mkdtempSync(join(tmpdir(), "armetiq-plan-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = join(dir, "plan.json");
  const env = { ...process.env, ARMETIQ_PI_INSTALL: "", ARMETIQ_VAULT_EXE: "" };
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", env });
  const plan = JSON.parse(run("plan", "dev").stdout);
  writeFileSync(input, JSON.stringify(plan));
  assert.match(run("trial", "dev", dir, "base", input).stderr, /upperBoundUsd/);
  for (const job of plan.jobs) Object.assign(job, { upperBoundUsd: 1, justification: "test: exceed total cap" });
  writeFileSync(input, JSON.stringify(plan));
  assert.match(run("trial", "dev", dir, "base", input).stderr, /at most \$10/);
});

test("ledger keeps the incumbent after a loss and checks both holdout snapshots", t => {
  const dir = mkdtempSync(join(tmpdir(), "armetiq-loop-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  function record(split, label, extensionHash, promptMs) {
    const rows = batch(split);
    rows[0].configuration.extensionHash = extensionHash;
    for (const row of rows.slice(1)) row.promptMs = promptMs;
    const path = join(dir, `${label}.jsonl`);
    writeFileSync(path, rows.map(row => JSON.stringify(row)).join("\n"));
    const child = spawnSync(process.execPath, [cli, "record", split, dir, label, path], { encoding: "utf8" });
    if (child.status !== 0) throw new Error(child.stderr);
    return JSON.parse(child.stdout);
  }
  assert.equal(record("dev", "start", "a", 100).decision, "baseline");
  assert.equal(record("dev", "loss", "b", 120).decision, "discard");
  assert.equal(record("dev", "repeat", "b", 120).plateau, false);
  assert.equal(record("dev", "win", "c", 80).against, "start");
  assert.equal(record("dev", "tie", "d", 80).plateau, false);
  assert.equal(record("dev", "slower", "e", 100).plateau, true);
  record("holdout", "control", "a", 100);
  assert.throws(() => record("holdout", "wrong", "b", 80), /snapshot/);
  assert.equal(record("holdout", "final", "c", 80).decision, "keep");
});

test("account for stack reads, not writes; prefer reuse without rewarding cache padding", () => {
  const rows = batch();
  const best = measure("dev", rows);
  assert.equal(best.tokens, 1500);
  assert.equal(best.cacheRead, 480);
  assert.equal(best.bySuite.stack.cacheRead, 360);
  assert.equal(best.bySuite.projects.tokens, 600);
  const worker = rows.at(-1).stackUsage[0];
  worker.input -= 5;
  worker.cacheRead += 5;
  assert.equal(decide(best, measure("dev", rows)).decision, "keep");
  worker.cacheRead += 10;
  rows.at(-1).agentTokens += 10;
  assert.equal(decide(best, measure("dev", rows)).decision, "discard");
});

test("adaptive screening ignores timing and cannot be scored as a serial finalist", () => {
  const rows = batch();
  Object.assign(rows[0].configuration, { execution: "sandboxed", runtime: "pinned" });
  for (const row of rows) Object.assign(row, { parallelism: "adaptive", execution: "sandboxed" });
  const best = measureScreen(rows);
  assert.throws(() => measureScreen([...rows, { type: "early-rejection" }]), /partial/);
  assert.throws(() => measure("dev", rows), /serial/);
  for (const row of rows.slice(1)) row.promptMs = 1;
  assert.equal(decide(best, measureScreen(rows)).decision, "discard");
  rows[1].usage.input--;
  rows[1].agentTokens--;
  assert.equal(decide(best, measureScreen(rows)).decision, "keep");
  for (const row of rows) row.parallelism = 1;
  assert.throws(() => decide(best, measure("dev", rows)), /conditions changed/);
});

test("faster answers cannot compensate for shifting failures to another case", () => {
  const rows = batch();
  rows[1].correct = rows[1].passed = false;
  const best = measure("dev", rows);
  rows[1].correct = rows[1].passed = true;
  rows.at(-1).correct = rows.at(-1).passed = false;
  rows.at(-1).promptMs = 10;
  assert.equal(decide(best, measure("dev", rows)).decision, "discard");
  rows.at(-1).correct = rows.at(-1).passed = true;
  assert.equal(decide(best, measure("dev", rows)).decision, "keep");
});

test("imported measurements reconcile token and cost receipts for every model call", () => {
  const rows = batch();
  const row = rows.at(-1);
  const usage = { input: 1, output: 0, cacheRead: 0, cacheWrite: 0 };
  row.usage.costUsd = 0.1;
  row.titleUsage = { ...usage, costUsd: 0.2 };
  row.stackUsage[0].costUsd = 0.3;
  row.workerUsage = [{ ...usage, costUsd: 0.01 }];
  row.agentTokens += 2;
  row.costUsd = 0.61;
  const measureRow = override => measure("dev", [...rows.slice(0, -1), { ...row, ...override }]);
  assert.equal(measureRow().tokens, 1502);
  for (const invalid of [
    { costUsd: undefined }, { costUsd: -1 }, { costUsd: 0.6 },
    { usage: { ...row.usage, costUsd: Infinity } },
    { titleUsage: { ...row.titleUsage, costUsd: -0.2 } },
    { stackUsage: [row.stackUsage[0], null] },
    { workerUsage: [usage] },
  ]) assert.throws(() => measureRow(invalid), /Invalid or incomplete measurement/);
});

test("fail closed on incomplete telemetry, missing or duplicated jobs and changed graders", () => {
  const rows = batch();
  const best = measure("dev", rows);
  rows[0].configuration.datasetAndGraderHash = "other";
  assert.throws(() => decide(best, measure("dev", rows)), /conditions/);
  assert.throws(() => measure("dev", [...rows, rows[1]]), /duplicate/);
  assert.throws(() => measure("dev", rows.slice(0, -1)), /Missing attempts/);
  delete rows.at(-1).stackUsage[0].cacheRead;
  assert.throws(() => measure("dev", rows), /incomplete/);
});
