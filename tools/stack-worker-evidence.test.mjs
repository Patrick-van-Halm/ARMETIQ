import assert from "node:assert/strict";
import { test } from "node:test";
import { workerPullRequestEvidence } from "../src-tauri/src/stack-task-state.js";

test("native shell PR evidence is scoped to the successful tool call", () => {
  const receive = workerPullRequestEvidence();
  const start = (toolCallId, command) => receive({ type: "tool_execution_start", toolName: "bash", toolCallId, args: { command } });
  const done = (toolCallId, output, exit_code) => receive({
    type: "tool_execution_end", toolName: "bash", toolCallId, isError: false,
    result: { structuredContent: { output, exit_code } },
  });
  const url = "https://github.com/acme/widget/pull/42";
  const lookup = JSON.stringify([{ url, headRefName: "fix", baseRefName: "main", state: "OPEN", isCrossRepository: false }]);
  start("lookup", "gh pr list --repo acme/widget --head fix --base main --state open --json url,headRefName,baseRefName,state,isCrossRepository");
  start("create", "gh pr create --repo acme/widget --base main");
  assert.equal(done("other", url, 0), undefined);
  assert.equal(done("create", url, 1), undefined);
  assert.deepEqual(done("lookup", lookup, 0), { url, source: "lookup" });
  start("success", "gh pr create --repo acme/widget --base main");
  assert.deepEqual(done("success", url, 0), { url, source: "create" });
});
