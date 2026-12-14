import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { dayAnalytics, dayGrant } from "./session-source.js";

const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const token = id(8);
const footer = `\n\n<armetiq_session_mentions>Use read_session.\nDay grant: ${token}\n</armetiq_session_mentions>`;
const userMessage = (content) => ({ type: "message", message: { role: "user", content } });

test("day grants come from an exact mention in user history, not tool or assistant text", () => {
  const authorized = userMessage(`Review #yesterday please${footer}`);
  for (const role of ["assistant", "toolResult"]) {
    assert.equal(dayGrant([{ ...authorized, message: { ...authorized.message, role } }]), undefined);
  }
  assert.equal(dayGrant([userMessage(`Review #yesterday-old${footer}`)]), undefined);
  assert.equal(dayGrant([userMessage("Review #yesterday")]), undefined);
  assert.equal(dayGrant([authorized]), token);
});

test("day analytics require a grant for this conversation and return only in-scope redacted counts and references", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "armetiq-session-access-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  const current = join(root, "primary", id(1));
  const other = join(root, "other", id(2));
  const archived = join(root, "other", id(3));
  const outside = join(root, "other", id(4));
  const day = { date: "2025-03-09", start: Date.parse("2025-03-09T05:00:00Z"), end: Date.parse("2025-03-10T04:00:00Z") };
  const entry = (id, parentId, timestamp, message) => ({ type: "message", id, parentId, message: { timestamp, ...message } });
  const call = (id, name) => ({ role: "assistant", content: [{ type: "toolCall", id, name, arguments: { path: "private-path" } }] });
  const writeLog = async (dir, rows) => {
    await mkdir(dir, { recursive: true });
    const data = [{ type: "session", version: 3 }, ...rows].map((row) => JSON.stringify(row)).join("\n");
    await writeFile(join(dir, "history.jsonl"), data);
  };
  const first = entry("request", null, day.start, call("call1", "check"));
  const end = entry("nextday", "ask", day.end, call("call5", "after_day"));
  await writeLog(other, [
    entry("before", null, day.start - 1, call("old", "before_day")),
    { ...first, parentId: "before" },
    entry("failure", "request", day.start + 1, { role: "toolResult", toolName: "check", toolCallId: "call1", isError: true, content: "private-error" }),
    entry("abandoned", "request", day.start + 2, call("call2", "abandoned_tool")),
    entry("retry", "failure", day.start + 3, call("call3", "check")),
    entry("ask", "retry", day.start + 4, call("call4", "ask")),
    end,
  ]);
  await writeLog(current, [first]);
  await writeLog(archived, [first]);
  await writeLog(outside, [{ ...end, parentId: null }]);
  await writeFile(join(archived, ".archived"), "");
  const trace = (id, name, startedAt) => ({ id, kind: "lifecycle", name, startedAt, meta: { secret: "private-telemetry" } });
  const steer = trace(id(5), "Steering dispatch requested", day.start + 6);
  await writeFile(join(other, "history.telemetry.jsonl"), [
    trace(id(6), "Retry scheduled", day.start + 5), steer, steer,
    trace(id(7), "Stop requested", day.end),
  ].map((row) => JSON.stringify(row)).join("\n"));
  await writeFile(join(other, `.session-day-${token}.json`), JSON.stringify(day));

  await assert.rejects(dayAnalytics(current, token, 0, 20), /authorize day analytics/);
  await assert.rejects(dayAnalytics(current, "../other", 0, 20), /authorize day analytics/);
  await writeFile(join(current, `.session-day-${token}.json`), JSON.stringify(day));
  const page = await dayAnalytics(current, token, 0, 20);
  assert.match(page, /2025-03-09 \(desktop local time\): 1 unarchived sessions/);
  assert.match(page, /3 recorded top-level calls; 1 tool failures; 0 assistant errors/);
  assert.match(page, /1 repeats of failed calls with identical saved arguments; 1 recorded engine retry events/);
  assert.match(page, /1 requests for user input, 0 aborted assistant responses, 1 steering requests, 0 stop requests/);
  assert.ok(page.includes(`check retry [#${id(2)} retry; after failure]`));
  assert.ok(page.includes(`Steering dispatch requested [#${id(2)} trace:${id(5)}]`));
  assert.doesNotMatch(page, /private-|before_day|after_day|abandoned_tool/);
  assert.match(await dayAnalytics(current, token, 0, 1), /Next offset: 1/);
});
