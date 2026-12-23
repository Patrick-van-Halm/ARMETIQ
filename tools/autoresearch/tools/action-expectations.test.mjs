import assert from "node:assert/strict";
import test from "node:test";
import { expectedActions } from "./action-expectations.mjs";
import { toolIdentity, toolInventory } from "./index.mjs";

const actionsFor = id => expectedActions({ ...toolIdentity(id), id });
const idsFor = pack => {
  const { dev, holdout } = toolInventory(pack);
  return [...dev.tools, ...holdout.tools];
};

test("public multi-action fixtures require the operation that delivers the result", () => {
  const examples = {
    "tool-code-discovery": ["find"],
    "tool-code-recovery": ["callers"],
    "tool-git-execution": ["show"],
    "tool-git-recovery": ["diff"],
    "tool-memory-recovery": ["forget"],
    "tool-read_session-efficiency": ["route"],
    "tool-read_session-recovery": ["messages"],
    "tool-read_skill-efficiency": ["section"],
    "tool-read_skill-discovery": ["section", "full"],
    "tool-browser_use-execution": ["switch_tab"],
    "tool-computer_use-execution": ["set_value"],
    "tool-checkout_mcp-efficiency": ["call"],
    "tool-repo_steer-holdout": ["send"],
  };
  for (const [id, actions] of Object.entries(examples)) {
    assert.deepEqual(actionsFor(id), actions, id);
  }
});

test("graph benchmark modes use registered sections, including separate reviews", () => {
  const examples = {
    "tool-code_graph-architecture-discovery": "connections",
    "tool-code_graph-architecture-efficiency": "dependencies",
    "tool-code_graph-architecture-holdout": "dependencies",
    "tool-code_graph-architecture-review": "connections",
    "tool-code_graph-contracts-review": "contracts",
    "tool-code_graph-languages-efficiency": "imports",
    "tool-code_graph-evidence-execution": "contracts",
  };
  for (const [id, action] of Object.entries(examples)) {
    assert.deepEqual(actionsFor(id), [action], id);
  }
});

test("all positive cases in multi-action packs carry an action without narrowing avoidance", () => {
  const multiAction = new Set([
    "browser_use", "checkout_mcp", "code", "code_graph", "computer_use", "git", "mcp_output",
    "memory", "pi_docs", "process_status", "read_session", "read_skill", "repo_steer", "wait_for",
  ]);
  for (const id of idsFor("tools")) {
    const { target, phase } = toolIdentity(id);
    const actions = actionsFor(id);
    if (multiAction.has(target) && phase !== "discrimination") {
      assert.ok(actions?.length, id);
    } else {
      assert.equal(actions, undefined, id);
    }
  }
});
