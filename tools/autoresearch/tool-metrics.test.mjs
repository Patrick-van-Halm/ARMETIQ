import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { jobsFor } from "./catalog.mjs";
import { prompt } from "./harness.mjs";
import { measure } from "./score.mjs";
import { coverage, setupTool } from "./tools/index.mjs";
import { observeTools, toolGrade } from "./tool-metrics.mjs";

test("targeted packs cover each mode once, disjoint from end-to-end", () => {
  const { tools, caseCount, toolCount } = coverage();
  assert.equal(toolCount, 42);
  assert.equal(caseCount, 300);
  const all = new Set();
  for (const split of ["dev", "holdout"]) {
    const jobs = jobsFor(split, "tools");
    const packed = Object.keys(tools).flatMap(name => jobsFor(split, `tool:${name}`));
    const key = job => `${job.case}/${job.round}`;
    assert.deepEqual(packed.map(key).sort(), jobs.map(key).sort());
    const graph = ["contracts", "architecture", "dependencies", "evidence", "imports", "impact", "languages", "changes", "trace"].flatMap(mode => jobsFor(split, `tool:code_graph:${mode}`));
    assert.deepEqual(graph.map(key).sort(), jobsFor(split, "tool:code_graph").map(key).sort());
    for (const job of [...jobs, ...jobsFor(split, "all")]) all.add(key(job));
  }
  assert.equal(all.size, 368 * 3);
  for (const [name, stats] of Object.entries(tools)) {
    const modes = name === "code_graph" ? 9 : 1;
    assert.deepEqual(stats, { devUse: 4 * modes, holdoutUse: modes, avoid: modes, total: 6 * modes });
  }
});

test("nested executions count once, with no tool payloads in the score", () => {
  const meter = observeTools("read");
  meter.record({ type: "extension_ui_request", method: "notify", message: 'armetiq-eval-tools:["read"]' });
  const event = { toolName: "read", toolCallId: "private-id", parentToolCallId: "outer", args: { path: "private.txt" } };
  meter.record({ ...event, type: "tool_execution_start" });
  meter.record({ ...event, type: "tool_execution_end", result: { content: [{ text: "private contents" }] } });
  const data = meter.finish();
  assert.doesNotMatch(JSON.stringify(data), /private/);
  assert.equal(data.toolUsage.read.nested, 1);
  const identity = { model: "local/test", datasetVersion: "5" };
  const rows = jobsFor("dev", "tool:read").map(job => ({ ...job, ...identity, ...data, type: "run", split: "dev",
    promptStarted: true, promptMs: 200, parentUsageComplete: true, usage: { input: 5, output: 1, cacheRead: 4, cacheWrite: 0, costUsd: 0 },
    agentTokens: 10, costUsd: 0, correct: true, passed: job.phase !== "discrimination" }));
  const summary = { ...identity, type: "summary", configuration: { pack: "tool:read", extensionHash: "ext", datasetAndGraderHash: "fixed" }, parallelism: 1, rounds: 3 };
  const score = () => measure("dev", [summary, ...rows]);
  const result = score();
  assert.equal(result.toolUsage.read.calls, 15);
  assert.equal(result.byTarget.read.adopted, 12);
  assert.equal(result.byTarget.read.avoided, 0);
  rows[4].toolUsage = {};
  assert.throws(score, /Inconsistent/);
  rows[4].passed = true;
  assert.equal(score().byTarget.read.avoided, 1);
  rows[0].targetRegistered = false;
  assert.throws(score, /Inconsistent/);
  assert.equal(toolGrade(rows[2], { ...rows[2], toolUsage: { read: { calls: 2, errors: 0 } } }), false);
});

test("a failing suite is a check result, but failure to launch isn't", () => {
  const job = { target: "check", phase: "efficiency", maxTargetCalls: 1 };
  for (const exit_code of [1, null]) {
    const meter = observeTools(job.target);
    meter.record({ type: "extension_ui_request", method: "notify", message: 'armetiq-eval-tools:["check"]' });
    meter.record({ type: "tool_execution_end", toolName: "check", isError: true, result: { details: { exit_code } } });
    assert.equal(toolGrade(job, { ...meter.finish(), correct: true }), exit_code === 1);
  }
});

const install = process.env.ARMETIQ_PI_INSTALL;
const executable = install && resolve(install, process.platform === "win32" ? "pi.exe" : "pi");
const offline = { model: "eval-local/fixture", extensionsDir: resolve("src-tauri/src") };
const provider = resolve("tools/autoresearch/fixtures/offline.js");
for (const [name, args] of Object.entries({
  codemode: { code: 'return await tools.read({path: "receipt.txt"})' },
  armetiq_loop_verdict: { done: true },
  subagent: { task: "Read receipt.txt" },
})) {
  test(`offline Pi executes ${name} through its production role`, { skip: !install, timeout: 45000 }, async t => {
    const root = await mkdtemp(join(tmpdir(), "armetiq-tool-"));
    t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10 }));
    const session = await mkdtemp(join(root, "session-"));
    const job = jobsFor("dev", `tool:${name}`)[0];
    const fixture = await setupTool(job, root, offline.extensionsDir, executable, session);
    t.after(() => fixture.dispose?.());
    fixture.extraExtensions = [...(fixture.extraExtensions ?? []), provider];
    fixture.env = { ...fixture.env, ARMETIQ_VAULT_EXE: "", ARMETIQ_CREDENTIAL_DIR: "", ARMETIQ_TEST_CALL: JSON.stringify({ name, arguments: args }) };
    if (name === "subagent") {
      const config = fixture.env.ARMETIQ_SUBAGENT_ARGS;
      const options = JSON.parse(await readFile(config, "utf8"));
      await writeFile(config, JSON.stringify([...options, "-e", provider]));
    }
    await writeFile(join(fixture.cwd, "receipt.txt"), "received-373");
    const result = await prompt(fixture, root, offline, executable);
    assert.equal(result.targetRegistered, true);
    assert.equal(result.toolUsage[name]?.errors, 0, result.answer);
    if (name === "codemode") assert.equal(result.toolUsage.read?.nested, 1, result.answer);
    if (name === "armetiq_loop_verdict") assert.ok(await fixture.verify(result.answer));
    if (name === "subagent") assert.equal(result.workerUsage.length, 1);
  });
}
