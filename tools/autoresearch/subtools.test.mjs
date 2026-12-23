import assert from "node:assert/strict";
import { test } from "node:test";
import { actionFor, actionsByTool } from "./subtools.mjs";

test("production selectors return only the registered canonical actions", () => {
  const selectors = {
    code_graph: "section",
    memory: "operation",
    read_session: "view",
    wait_for: "mode",
  };
  for (const [tool, actions] of Object.entries(actionsByTool)) {
    assert.equal(new Set(actions).size, actions.length, tool);
    for (const input of [undefined, null, "{}", [], 1]) {
      assert.equal(actionFor(tool, input), "unknown", tool);
    }
    if (["checkout_mcp", "mcp_output", "pi_docs", "process_status", "repo_steer"].includes(tool)) continue;
    const field = Object.hasOwn(selectors, tool) ? selectors[tool] : "action";
    for (const action of actions) {
      assert.equal(actionFor(tool, { [field]: action }), action, `${tool}.${action}`);
    }
    const privateValue = "private-user-value";
    for (const invalid of [privateValue, "constructor", "__proto__", null, [], { toString: () => actions[0] }]) {
      assert.equal(actionFor(tool, { [field]: invalid }), "unknown", tool);
    }
  }
  assert.ok(actionsByTool.code.includes("definition"), "Ansible registration");
  assert.equal(actionFor("code_graph", { section: "architecture" }), "unknown", "benchmark pack, not a section");
  assert.equal(actionFor("code_graph", { section: "evidence" }), "unknown");
});

test("omitted selectors follow production defaults and malformed calls do not", () => {
  assert.equal(actionFor("code_graph", {}), "contracts");
  assert.equal(actionFor("code_graph", {}, { nativeGraph: false }), "contracts");
  assert.equal(actionFor("code_graph", {}, { nativeGraph: true }), "connections");
  assert.equal(actionFor("code_graph", { section: "contracts" }, { nativeGraph: true }), "contracts");
  assert.equal(actionFor("code_graph", { section: null }, { nativeGraph: true }), "unknown");
  assert.equal(actionFor("read_skill", {}), "outline");
  assert.equal(actionFor("read_session", { session: "private-session-id" }), "messages");
  assert.equal(actionFor("read_session", { session: "#yesterday" }), "route");
  assert.equal(actionFor("read_session", { session: "private-session-id", view: "route" }), "route");

  for (const name of ["browser_use", "code", "computer_use", "git", "memory", "wait_for"]) {
    assert.equal(actionFor(name, {}), "unknown", name);
  }
  assert.equal(actionFor("git", Object.create({ action: "diff" })), "unknown");
});

test("MCP dispatch is classified without exposing a dynamic tool name or arguments", () => {
  assert.deepEqual(actionsByTool.checkout_mcp, ["inventory", "call"]);
  assert.equal(actionFor("checkout_mcp", { repo: "private-checkout" }), "inventory");
  assert.equal(actionFor("checkout_mcp", { name: "mcp__private-name", args: { query: "private" } }), "call");
  assert.equal(actionFor("checkout_mcp", { name: "private-name" }), "unknown");
  assert.equal(actionFor("checkout_mcp", { name: null }), "unknown");
  for (const tool of ["read", "check", "mcp__private-name", "unregistered", "constructor", "__proto__"]) {
    assert.equal(actionFor(tool, { action: "status" }), undefined, tool);
  }
});

test("MCP output and Pi docs classify search without retaining the search text", () => {
  for (const [tool, field, fallback, max] of [
    ["mcp_output", "search", "page", 500],
    ["pi_docs", "query", "read", 200],
  ]) {
    assert.deepEqual(actionsByTool[tool], ["search", fallback]);
    assert.equal(actionFor(tool, {}), fallback);
    assert.equal(actionFor(tool, { [field]: "private-lookup" }), "search");
    assert.equal(actionFor(tool, Object.create({ [field]: "inherited" })), fallback);
    for (const value of ["", null, 123, "x".repeat(max + 1)]) {
      assert.equal(actionFor(tool, { [field]: value }), "unknown");
    }
  }
});

test("steering and process lookups classify branch selectors without emitting values", () => {
  assert.deepEqual(actionsByTool.repo_steer, ["send", "status"]);
  assert.equal(actionFor("repo_steer", { repo: "private-checkout", id: "private-task" }), "status");
  assert.equal(actionFor("repo_steer", { message: "private-instructions" }), "send");
  for (const message of ["", null, 123, "x".repeat(16_001)]) {
    assert.equal(actionFor("repo_steer", { message }), "unknown");
  }

  assert.deepEqual(actionsByTool.process_status, ["pid", "port"]);
  assert.equal(actionFor("process_status", { pid: 1 }), "pid");
  assert.equal(actionFor("process_status", { port: 65_535 }), "port");
  for (const input of [{}, { pid: 1, port: 2 }, { pid: "1" }, { pid: 2_147_483_648 }, { port: 65_536 }, Object.create({ port: 1 })]) {
    assert.equal(actionFor("process_status", input), "unknown");
  }
});
