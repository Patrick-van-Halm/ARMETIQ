import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { planCheckpointRestorer } from "../src-tauri/src/output-style.js";

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "typebox") return next("data:text/javascript,export const Type = {};", context);
    return next(specifier, context);
  },
});
const { workerRecaller } = await import("../src-tauri/src/subagent-runtime.js").finally(() => hooks.deregister());

function sessionTree() {
  const entries = new Map();
  let leaf;
  let branchReads = 0;
  return {
    append(entry) {
      leaf = { ...entry, id: String(entries.size + 1), parentId: leaf?.id ?? null };
      entries.set(leaf.id, leaf);
      return leaf.id;
    },
    rewind(id) { leaf = entries.get(id); },
    getEntry: (id) => entries.get(id),
    getLeafEntry: () => leaf,
    get branchReads() { return branchReads; },
    getBranch() {
      branchReads++;
      const branch = [];
      for (let entry = leaf; entry; entry = entries.get(entry.parentId)) branch.push(entry);
      return branch.reverse();
    },
  };
}

const user = { role: "user", content: "Continue", timestamp: 100 };
const message = (message) => ({ type: "message", message });
const plan = (line) => message({ role: "assistant", content: [{ type: "text", text: `Plan checkpoint: ${line}` }], stopReason: "stop" });
const worker = (id, outcome) => ({ type: "custom", customType: "armetiq-subagent-checkpoint", data: { id, task: "Check", outcome } });

test("worker recall follows branches and reads visibility from the current projected messages", () => {
  const session = sessionTree();
  session.append(message(user));
  const base = session.append(worker("1", "Original"));
  const recall = workerRecaller();
  assert.match(recall([user], session).messages[0].content, /Original/);

  session.append(worker("1", "Updated"));
  const report = { role: "custom", customType: "armetiq-subagent", details: { subagent: { id: "1" } } };
  assert.equal(recall([user, report], session), undefined);
  assert.match(recall([user], session).messages[0].content, /Updated/);
  assert.equal(session.branchReads, 1);

  session.rewind(base);
  session.append(worker("2", "Sibling"));
  const { messages: [recalled, active] } = recall([user], session);
  assert.match(recalled.content, /Original/);
  assert.match(recalled.content, /Sibling/);
  assert.doesNotMatch(recalled.content, /Updated/);
  assert.equal(active, user);
});

test("plan restore invalidates on edits, new checkpoints, compaction, and branch changes", () => {
  const session = sessionTree();
  session.append(message(user));
  const source = session.append(plan("Original"));
  const kept = session.append(message({ role: "toolResult" }));
  const compact = (firstKeptEntryId) => session.append({ type: "compaction", firstKeptEntryId });
  const base = compact(kept);
  const restore = planCheckpointRestorer();
  const summary = { role: "compactionSummary" };
  const projected = [summary, user];
  const restored = () => restore(projected, session)[1].content[0].text;
  assert.deepEqual(restore([summary], session), [summary]);
  assert.equal(restored(), "Plan checkpoint: Original");

  session.append(message(user));
  assert.equal(restored(), "Plan checkpoint: Original");
  session.append({ type: "context_edit", targetId: source, replacement: null });
  assert.equal(restore(projected, session), projected);
  assert.equal(session.branchReads, 1);

  session.rewind(base);
  assert.equal(restored(), "Plan checkpoint: Original");
  session.append(plan("Replacement"));
  assert.equal(restore(projected, session), projected);
  compact(session.append(message({ role: "toolResult" })));
  assert.equal(restored(), "Plan checkpoint: Replacement");
  session.append(plan("closed"));
  assert.equal(restore(projected, session), projected);
});
