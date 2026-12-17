import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { extname } from "node:path";
import { test } from "node:test";
import replayExtension from "../src-tauri/src/session-replay.js";

// Match Vite's extensionless source imports for the renderer reducer.
const imports = registerHooks({
  resolve(specifier, context, next) {
    return next(
      specifier.startsWith(".") && !extname(specifier) && context.parentURL?.includes("/src/")
        ? `${specifier}.ts`
        : specifier,
      context,
    );
  },
});
const { applyEvent } = await import("../src/engine/pi-session-events.ts");
const { emptySession } = await import("../src/engine/pi-workspace-state.ts");
const { isStackReportPending } = await import("../src/engine/stack-execution.ts");
const { stackToolExecution } = await import("../src/conversation/stack-tool-execution.ts");
imports.deregister();

const session = () => ({ ...emptySession, session: { id: "chat", connected: true } });
const run = (id, repo) => ({ id, repo, model: "Test model", transcript: [] });
const snapshot = (worker, status) => ({
  type: "extension_ui_request",
  method: "notify",
  message: `armetiq-subagent:${JSON.stringify({ ...worker, status })}`,
});

function replay(state, messages, branch) {
  let handler;
  replayExtension({ on() {}, registerCommand: (_name, command) => { handler = command.handler; } });
  const requestId = `armetiq-history-${crypto.randomUUID()}`;
  handler(requestId, {
    sessionManager: { buildSessionProjection: () => ({ messages }), getBranch: () => branch },
    ui: { notify: (notice) => {
      const parsed = JSON.parse(notice.slice(`armetiq-history:${requestId}:`.length));
      state = Array.isArray(parsed)
        ? applyEvent(state, { type: "host_history", messages: parsed }, true)
        : applyEvent(state, { type: "host_ready" }, true);
    } },
  });
  return state;
}

const checkpoint = (id, repo, status, extra) => ({
  type: "custom", customType: "armetiq-stack-task", data: { id, repo, status, ...extra },
});

test("stack work distinguishes delivery from execution and reconciles saved outcomes after restart", () => {
  const api = run("api-task", "api");
  const lookup = run("lookup-task", "portal");
  const pending = run("pending-task", "portal");
  const liveReport = {
    role: "custom",
    customType: "armetiq-subagent",
    details: { subagent: api, report: { status: "finished", text: "API updated." } },
  };
  let state = applyEvent(session(), { type: "agent_start" }, true);
  state = applyEvent(state, snapshot(api, "finished"), true);
  state = applyEvent(state, snapshot(pending, "working"), true);
  assert.deepEqual(state.subagents.map(isStackReportPending), [true, false]);
  state = applyEvent(state, snapshot(api, "working"), true);
  assert.equal(state.subagents[0].status, "Finished");
  state = applyEvent(state, { type: "entry_appended", entry: liveReport }, true);
  state = applyEvent(state, { type: "message_end", message: liveReport }, true);
  assert.equal(state.items.filter(({ kind }) => kind === "subagent-report").length, 1);
  assert.equal(isStackReportPending(state.subagents[0]), false);

  const pr = "https://github.com/acme/portal/pull/42";
  const replayed = replay(session(), [liveReport, { ...liveReport, id: "recorded-id" }], [
    checkpoint(lookup.id, "2:portal", "working"),
    checkpoint(pending.id, "2:portal", "queued"),
    checkpoint(lookup.id, "2:portal", "failed", {
      task: "Fix the portal login",
      result: "Retry login at https://example.com/?token=private-value",
      pullRequests: [{ url: pr, source: "lookup" }],
      subagent: { ...lookup, transcript: [{ role: "assistant", text: "Authorization: Bearer private-fixture-token" }] },
    }),
  ]);
  assert.equal(replayed.items.filter(({ kind }) => kind === "subagent-report").length, 1);
  assert.deepEqual(replayed.subagents.map(({ id, status }) => [id, status]), [
    [api.id, "Finished"], [pending.id, "Interrupted"], [lookup.id, "Failed"],
  ]);
  const failure = replayed.subagents.find(({ id }) => id === lookup.id);
  assert.match(failure.result, /token=REDACTED/);
  assert.equal(failure.task, "Fix the portal login");
  assert.deepEqual(failure.pullRequests, [{ url: pr, created: false }]);
  assert.deepEqual(failure.transcript, [{ role: "assistant", text: "Authorization: REDACTED" }]);
  assert.equal(isStackReportPending(failure), false);
});

test("repository history resets on a new prompt, not a steer or late report", () => {
  const prompt = { kind: "message", role: "user" };
  const old = { ...run("old", "portal"), callId: "first", status: "Finished", reported: true };
  const current = { ...old, id: "current", callId: "second" };
  const items = [
    prompt,
    { kind: "tool", name: "repo_work", id: old.callId },
    prompt,
    { kind: "tool", name: "repo_work", id: current.callId },
    { ...prompt, steered: true },
    { kind: "subagent-report", run: old },
  ];
  assert.deepEqual(stackToolExecution(items, undefined, [old, current]), [current]);
  assert.deepEqual(stackToolExecution(items, items.length, [old, current]), []);
});

test("an explicitly scoped direct call is not a background worker awaiting a report", () => {
  const call = { toolName: "read", toolCallId: "read-file", args: { path: "2:portal/index.ts" } };
  let state = applyEvent(session(), { type: "agent_start" }, true);
  state = applyEvent(state, { type: "tool_execution_start", ...call }, true);
  assert.deepEqual(stackToolExecution(state.items, 0, []).map(({ repo, status }) => [repo, status]), [["portal", "Running"]]);
  state = applyEvent(state, { type: "tool_execution_end", ...call }, true);
  const resolvedCall = { ...call, toolCallId: "default-repo", args: { path: "other.ts" } };
  state = applyEvent(state, {
    type: "tool_execution_end", ...resolvedCall,
    result: { details: { stackRepo: "2:portal" } },
  }, true);
  const [direct] = stackToolExecution(state.items, 0, []);
  assert.equal(direct.id, "default-repo");
  assert.equal(direct.status, "Finished");
  assert.equal(isStackReportPending(direct), false);
});
