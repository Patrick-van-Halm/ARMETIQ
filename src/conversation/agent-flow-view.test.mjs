import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { extname } from "node:path";
import { test } from "node:test";
import {
  flowReportText,
  flowSections,
  flowTranscript,
  modelText,
  quotaWaitText,
  reviewsText,
} from "./agent-flow-view.ts";

test("quota waits and fallbacks are shown from flow metadata", () => {
  assert.match(
    quotaWaitText({ flow: { waitUntil: Date.now() } }),
    /^Waiting for quota reset /,
  );
  assert.equal(quotaWaitText({ flow: {} }), undefined);
  assert.equal(
    modelText({ model: "GPT", flow: { fallbackFrom: "Opus" } }),
    "Opus → GPT (quota fallback)",
  );
  assert.equal(
    modelText({ model: "Opus", flow: { fallbackFrom: "Opus", provider: "b" } }),
    "Opus → Opus via b (quota fallback)",
  );
  assert.equal(modelText({ model: "Opus" }), "Opus");
});

test("the final case's transcript drops the engine's handoff note", () => {
  const note = { role: "orchestrator", text: "Agent flow finished. Review." };
  const work = { role: "assistant", text: "Done" };
  const run = (handoff) => ({ flow: { handoff }, transcript: [work, note] });
  assert.deepEqual(flowTranscript(run("finished")), [work]);
  assert.deepEqual(flowTranscript(run(undefined)), [work, note]);
});

// Match Vite's extensionless source imports for the engine parsers.
const imports = registerHooks({
  resolve(specifier, context, next) {
    return next(
      specifier.startsWith(".") &&
        !extname(specifier) &&
        context.parentURL?.includes("/src/")
        ? `${specifier}.ts`
        : specifier,
      context,
    );
  },
});
const { readHistory } = await import("../engine/pi-session-history.ts");
const { applySubagentNotice, interruptWorkers, subagentNotice } = await import(
  "../engine/subagent-events.ts"
);
const { applyStackReport, restoreStackExecution } = await import(
  "../engine/stack-execution.ts"
);
imports.deregister();

const flowRun = (runId, extra = {}) => ({
  id: "3",
  model: "Opus",
  transcript: [],
  flow: { runId, stage: 2, stages: 2, name: "Build", ...extra },
});
const saved = [
  {
    role: "custom",
    customType: "armetiq-subagent",
    id: "m",
    details: {
      attemptId: "a",
      subagent: flowRun("r", {
        agent: " Plan ",
        validates: [" Plan ", 1],
        handoff: "finished",
        provider: " openai ",
        waitUntil: 5,
        fallbackFrom: " Old ",
      }),
      report: { status: "finished", text: "Done." },
    },
  },
];
const liveRow = (runId) =>
  interruptWorkers(
    applySubagentNotice(
      [],
      `${subagentNotice}${JSON.stringify({ ...flowRun(runId), status: "working", task: "t" })}`,
    ),
  );

test("restored flow reports keep stage, validators and handoff", () => {
  const [report] = readHistory(saved);
  assert.deepEqual(report.run.flow, {
    runId: "r",
    stage: 2,
    stages: 2,
    name: "Build",
    provider: "openai",
    agent: "Plan",
    validates: ["Plan"],
    waitUntil: 5,
    fallbackFrom: "Old",
    handoff: "finished",
  });
});

test("a flow report settles its interrupted live row, only for the same run", () => {
  const items = readHistory(saved);
  const status = (rows) => rows.map((row) => row.status);
  assert.deepEqual(status(applyStackReport(liveRow("r"), items[0])), [
    "Finished",
  ]);
  assert.deepEqual(status(applyStackReport(liveRow("old"), items[0])), [
    "Interrupted",
  ]);
  assert.deepEqual(status(restoreStackExecution(saved, items, liveRow("r"))), [
    "Finished",
  ]);
});

test("validators name the reviewed cases and their models from the same run", () => {
  const flow = (runId, name, validates) => ({ runId, name, validates });
  const peers = [
    { model: "Opus", flow: { ...flow("r", "Build"), provider: "anthropic" } },
    { model: "Old", flow: flow("other", "Docs") },
  ];
  assert.deepEqual(
    reviewsText({ flow: flow("r", "Check", ["Build", "Docs"]) }, peers),
    {
      summary: "Reviews Build (Opus), Docs",
      detail: "Reviews Build (Opus via anthropic), Docs",
    },
  );
  assert.equal(reviewsText({ flow: flow("r", "Build") }, peers), undefined);
});

test("handoff note is lifted out of the last report", () => {
  const run = { flow: { handoff: "finished" } };
  assert.equal(
    flowReportText(run, "Agent flow finished. Review.\n\nBody"),
    "Body",
  );
  assert.equal(
    flowReportText({}, "Agent flow x\n\nBody"),
    "Agent flow x\n\nBody",
  );
});

test("parallel assignments keep their shared validator reports separate", () => {
  const rows = [
    { runId: "a", agent: "UI", stage: 2, name: "Review" },
    { runId: "b", agent: "API", stage: 1, name: "API" },
    { runId: "a", agent: "UI", stage: 1, name: "UI" },
    { runId: "b", agent: "API", stage: 2, name: "Review" },
  ];
  assert.deepEqual(
    flowSections(rows, (flow) => ({ flow })).map(({ rows }) =>
      rows.map(({ runId, name }) => [runId, name]),
    ),
    [
      [
        ["a", "UI"],
        ["a", "Review"],
      ],
      [
        ["b", "API"],
        ["b", "Review"],
      ],
    ],
  );
});

test("rows split into helpers then ordered stages", () => {
  const rows = [
    { id: "b", flow: { stage: 2, stages: 2 } },
    { id: "h" },
    { id: "a", flow: { stage: 1, stages: 2 } },
  ];
  assert.deepEqual(
    flowSections(rows, (row) => row).map(({ key, rows }) => [
      key,
      rows.map(({ id }) => id),
    ]),
    [
      ["helpers", ["h"]],
      ["stage:1", ["a"]],
      ["stage:2", ["b"]],
    ],
  );
});
