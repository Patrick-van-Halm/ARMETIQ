import assert from "node:assert/strict";
import { test } from "node:test";
import {
  resumeEvidence,
  stackResumeEvidence,
} from "./session-resume-evidence.ts";

const worker = (id, repo, repoAddress, status) => ({
  id,
  repo,
  repoAddress,
  status,
  model: "Test",
  task: "Update the repository",
  transcript: [],
});

test("reopened stack preserves the completed member's report and isolates the interrupted member", () => {
  // Two repos can have the same worker label but different file-view names.
  const completed = worker("done", "web", "1:web", "Finished");
  const interrupted = worker("partial", "web", "2:web", "Interrupted");
  interrupted.transcript.push({ role: "result", text: "Updated src/index.ts" });
  const report = {
    kind: "subagent-report",
    id: "stack-report:done",
    status: "Finished",
    run: completed,
    text: "Finished the API update.",
  };
  const items = [report];
  const workers = [completed, interrupted];
  const byMember = stackResumeEvidence(["web", "web (2)"], items, workers);

  assert.equal(byMember.get("web").report, report);
  assert.equal(byMember.get("web (2)").latest, interrupted);
  assert.equal(byMember.get("web (2)").report, undefined);
  const resume = resumeEvidence(items, workers);
  assert.equal(resume.result.id, report.id);
  assert.deepEqual(
    resume.interrupted.map(({ id }) => id),
    [interrupted.id],
  );
});

test("a saved question is actionable without a live worker, but a newer report resolves it", () => {
  const run = worker("general", undefined, undefined, "Waiting");
  const assignment = {
    kind: "tool",
    name: "subagent",
    id: "started",
    status: "Finished",
    delegation: "started",
    args: { task: "Inspect the checkout" },
    subagent: run,
  };
  const question = {
    kind: "subagent-report",
    id: "question",
    status: "Waiting",
    run,
    text: "Which base branch?",
  };
  const items = [assignment, question];
  assert.deepEqual(resumeEvidence(items, []).unresolved, {
    label: "Worker general",
    itemId: question.id,
    question: question.text,
    task: assignment.args.task,
  });
  assert.equal(resumeEvidence(items, [run]).unresolved, undefined);
  assert.equal(
    resumeEvidence([...items, { ...question, status: "Finished" }], [])
      .unresolved,
    undefined,
  );
});
