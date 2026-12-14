import assert from "node:assert/strict";
import { test } from "node:test";
import { routeCheckout, stackRoots } from "../src-tauri/src/stack-routing.js";

test("virtual paths select the same member as the explorer without letting edits cross checkouts", () => {
  const roots = stackRoots(new Map([["1:lib"], ["2:lib"], ["3:client"]]));
  assert.deepEqual(routeCheckout(roots, "code", { path: "lib (2)/index.ts", action: "references" }),
    { address: "2:lib", args: { path: "index.ts", action: "references" } });
  assert.deepEqual(routeCheckout(roots, "read", { repo: "3:client", path: "./lib/a", more: ["client/b:2-4"] }),
    { address: "3:client", args: { path: "./lib/a", more: ["b:2-4"] } });
  assert.equal(routeCheckout(roots, "grep", { pattern: "x" }).address, undefined);
  for (const [tool, input] of [
    ["bash", {}], ["write", { path: "file" }], ["code", { repo: "missing", path: "lib/index.ts" }],
    ["edit", { path: "lib/index.ts", edits: [{ path: "client/file" }] }],
    ["read", { path: "client/a", more: ["../lib/b"] }],
  ]) assert.throws(() => routeCheckout(roots, tool, input), /repo|checkout/);
});
