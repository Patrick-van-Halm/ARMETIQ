import assert from "node:assert/strict";
import { test } from "node:test";
import {
  groupWorkers,
  sessionWorkerStates,
  summarizeWorkers,
} from "./subagent-grouping.ts";
import { parseWorkerReportText } from "./worker-report-text.ts";

const call = (id, worker) => ({
  kind: "tool",
  id,
  name: "subagent",
  status: "Finished",
  args: { id: worker },
  delegation: "started",
});
const report = (id, worker, status) => ({
  kind: "subagent-report",
  id,
  status,
  text: "x",
  run: { id: worker, model: "m", transcript: [] },
});

test("events for one worker merge into its latest status", () => {
  const entries = groupWorkers([
    call("a", "1"),
    call("b", "2"),
    report("c", "1", "Finished"),
  ]);
  assert.deepEqual(
    entries.map((e) => [e.key, e.state, e.events]),
    [
      ["worker:1", "done", 2],
      ["worker:2", "running", 1],
    ],
  );
  assert.equal(
    summarizeWorkers(entries, false),
    "2 workers · 1 done, 1 running",
  );
});

test("a stop in a later reply settles a worker its start group still shows running", () => {
  const start = [call("a", "1"), call("b", "2")];
  const session = sessionWorkerStates([
    ...start,
    { kind: "message", id: "m", role: "user", text: "go", author: null },
    report("c", "1", "Stopped"),
    report("d", "2", "Finished"),
  ]);
  const entries = groupWorkers(start, session);
  assert.deepEqual(
    entries.map((e) => e.state),
    ["stopped", "done"],
  );
  assert.equal(
    summarizeWorkers(entries, false),
    "2 workers · 1 done, 1 stopped",
  );
});

test("parses worker report text", () => {
  const parsed = parseWorkerReportText(
    "Subagent 8 (Claude Sonnet 5.5) finished:\nAssignment: x\n\nDone",
  );
  assert.equal(parsed?.id, "8");
  assert.equal(parsed?.model, "Claude Sonnet 5.5");
  assert.equal(parsed?.outcome, "finished");
  assert.equal(parseWorkerReportText("Hello"), null);
  assert.equal(
    parseWorkerReportText("Subagent 1: The subagent was stopped.")?.outcome,
    "stopped",
  );
  assert.equal(parseWorkerReportText("Subagent 3: please retry"), null);
});
