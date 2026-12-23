import assert from "node:assert/strict";
import { test } from "node:test";
import { jobsFor } from "./catalog.mjs";
import { addToolUsage, observeTools, toolGrade } from "./tool-metrics.mjs";

test("action packs narrow alternatives, retain avoidance and reject missing coverage", () => {
  const pack = jobsFor("dev", "tool:pi_docs:action:search");
  assert.ok(pack.some(job => job.phase === "discrimination" && !job.expectedActions));
  for (const job of pack.filter(job => job.phase !== "discrimination")) assert.deepEqual(job.expectedActions, ["search"]);
  assert.throws(() => jobsFor("dev", "tool:code:action:rename"), /No dev cases/);
  assert.throws(() => jobsFor("holdout", "tool:git:action:diff"), /No holdout cases/);
});

const job = { target: "code_graph", expectedActions: ["imports"], phase: "execution" };

function observe(names, calls, nativeGraph = true) {
  const meter = observeTools(job.target, { nativeGraph, expectedActions: job.expectedActions });
  meter.record({ type: "extension_ui_request", method: "notify", message: "armetiq-eval-tools:" + JSON.stringify(names) });
  for (const [toolName, args, isError = false] of calls) {
    const event = { toolName, toolCallId: "private-id", parentToolCallId: "outer" };
    meter.record({ ...event, type: "tool_execution_start", args });
    meter.record({ ...event, type: "tool_execution_end", isError, result: { content: [{ text: "private" }] } });
  }
  return { ...meter.finish(), correct: true };
}

test("unified and split tools need successful adoption of the requested section", () => {
  for (const [name, args] of [["code_graph", { section: "imports" }], ["graph_sources", { section: "imports" }], ["graph_imports", {}]]) {
    const row = observe([name], [[name, args]]);
    assert.equal(toolGrade(job, row), true);
    assert.equal(row.toolUsage.code_graph.actions.imports.nested, 1);
    assert.doesNotMatch(JSON.stringify(row), /private/);
  }
  assert.equal(observe(["code_graph"], [], false).targetRegistered, false);
  assert.equal(observe(["graph_projects"], []).targetRegistered, false);
  const wrong = observe(["code_graph"], [["code_graph", {}], ["code_graph", { section: "imports" }, true]]);
  assert.equal(toolGrade(job, wrong), false);
  assert.equal(wrong.toolUsage.code_graph.actions.connections.calls, 1);
});

test("recovery, efficiency and avoidance count the entire family", () => {
  const row = observe(["graph_imports", "graph_trace"], [["graph_trace", {}, true], ["graph_imports", {}]]);
  assert.equal(toolGrade({ ...job, phase: "recovery" }, row), true);
  assert.equal(toolGrade({ ...job, phase: "efficiency" }, row), false);
  assert.equal(toolGrade({ ...job, phase: "discrimination" }, row), false);
});

test("unknown selectors are redacted; action counters must reconcile with the family", () => {
  const row = observe(["code_graph"], [["code_graph", { section: "private-query" }, true]]);
  assert.doesNotMatch(JSON.stringify(row), /private/);
  const totals = new Map();
  addToolUsage(totals, row.toolUsage);
  assert.equal(totals.get("code_graph").actions.unknown.errors, 1);
  row.toolUsage.code_graph.actions.unknown.resultBytes++;
  assert.throws(() => addToolUsage(new Map(), row.toolUsage), /Inconsistent action/);
});
