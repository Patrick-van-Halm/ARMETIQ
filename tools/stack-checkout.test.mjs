import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkWorkspacePath, excludedWorkspaceGlobs, setWorkspacePathGuard } from "../src-tauri/src/code-navigation.js";
import { checkoutRouter, checkoutRuntime, checkoutScopeBlock, installCheckoutGuard } from "../src-tauri/src/stack-checkout.js";

test("routes exact tool arguments to the selected checkout, lazily reusing only its own session", async (t) => {
  const members = [{ path: "alpha" }, { path: "beta" }];
  const launches = [];
  const closed = [];
  let stopStarted;
  const waiting = new Promise((resolve) => { stopStarted = resolve; });
  const router = checkoutRouter({ members, addresses: ["1:alpha", "2:beta"], skills: [[], []],
    prepare: async ({ path }) => ({ identity: path, scope: { nested: [], skills: [] }, launch: { cwd: path } }),
    start({ cwd, onRecord }) {
      launches.push(cwd);
      let call;
      let cancel;
      return {
        async request({ type, message }) {
          if (type === "get_state") return { model: { provider: checkoutRuntime, id: checkoutRuntime } };
          if (type !== "prompt") return {};
          if (message.startsWith("/armetiq-checkout-call ")) call = JSON.parse(message.slice(message.indexOf(" ") + 1));
          return { disposition: "handled" };
        },
        async prompt() {
          if (call.args.path === "wait.txt") {
            await new Promise((_, reject) => {
              cancel = reject;
              stopStarted();
            });
          }
          const result = { content: [{ type: "text", text: cwd }], details: call.args, structuredContent: { cwd }, isError: false };
          const parentToolCallId = `checkout_${call.id}`;
          onRecord({ type: "tool_execution_update", parentToolCallId, partialResult: result });
          onRecord({ type: "tool_execution_end", parentToolCallId, result, isError: false });
        },
        close() {
          this.error = "closed";
          closed.push(cwd);
          cancel?.(new Error("closed"));
        },
      };
    },
  });
  t.after(() => router.close());
  assert.deepEqual(launches, []);
  assert.equal((await router.call({ path: "alpha" }, "read", {})).isError, true);
  assert.equal((await router.call(members[0], "codemode", {})).isError, true);
  assert.equal((await router.call(members[0], "mcp__test__echo", {})).isError, true);
  assert.deepEqual(launches, []);
  assert.equal((await router.call(members[0], "process_status", { pid: 123 })).isError, false);
  const args = { path: "file.txt", more: ["other.txt:6-9"], offset: 2 };
  const updates = [];
  const read = await router.call(members[0], "read", args, undefined, (value) => updates.push(value));
  assert.deepEqual(read, { content: [{ type: "text", text: "alpha" }], details: args, structuredContent: { cwd: "alpha" }, isError: false });
  assert.deepEqual(updates, [read]);
  assert.deepEqual(await router.call(members[0], "read", args), read);
  assert.equal((await router.call(members[1], "read", args)).structuredContent.cwd, "beta");
  assert.deepEqual(launches, ["alpha", "beta"]);

  const abort = new AbortController();
  const cancelled = router.call(members[0], "read", { path: "wait.txt" }, abort.signal);
  await waiting;
  abort.abort();
  assert.equal((await cancelled).isError, true);
  assert.deepEqual(await router.call(members[0], "read", args), read);
  assert.deepEqual(launches, ["alpha", "beta", "alpha"]);
  assert.deepEqual(closed, ["alpha"]);

  const queued = router.call(members[0], "read", args);
  const ending = router.endTurn();
  assert.deepEqual(await queued, read);
  await ending;
  assert.deepEqual(closed.sort(), ["alpha", "alpha", "beta"]);
  assert.equal((await router.call(members[1], "read", args)).structuredContent.cwd, "beta");
  assert.deepEqual(launches, ["alpha", "beta", "alpha", "beta"]);
});

test("checks each direct path, including aliases and tools that supply multiple paths", (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "armetiq-checkout-scope-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const cwd = join(tmp, "checkout");
  mkdirSync(join(cwd, "nested"), { recursive: true });
  symlinkSync(tmp, join(cwd, "escape"), process.platform === "win32" ? "junction" : "dir");
  const members = [{ path: "nested", address: "2:nested" }];
  const scope = (toolName, input) => checkoutScopeBlock({ toolName, input }, cwd, members);
  assert.match(scope("read", { path: "safe.txt", more: ["escape/outside.txt:1-3"] }).reason, /outside/);
  assert.match(scope("edit", { edits: [{ path: "nested/untouched.txt" }] }).reason, /HANDOFF TO 2:nested/);
  installCheckoutGuard(cwd, members);
  t.after(() => setWorkspacePathGuard(undefined));
  assert.equal(scope("grep", { path: ".", pattern: "hello" }), undefined);
  assert.deepEqual(excludedWorkspaceGlobs(cwd), ["!/nested", "!/nested/**"]);
  assert.match(scope("grep", { path: ".", options: ["--follow"] }).reason, /symlinks/);
  assert.match(scope("code", { path: "nested/entry.ts", action: "rename", apply: true }).reason, /HANDOFF TO 2:nested/);
  assert.throws(() => checkWorkspacePath(join(cwd, "nested", "rename-target.ts")), /HANDOFF TO 2:nested/);
  assert.match(scope("check", { program: "node", args: ["nested/verify.js"] }).reason, /HANDOFF TO 2:nested/);
  assert.match(scope("powershell", { command: "Set-Location nested" }).reason, /HANDOFF TO 2:nested/);
  assert.equal(scope("find", { path: "sibling", pattern: "*.txt" }), undefined);
  assert.equal(scope("write", { path: "new/path.txt" }), undefined);
});
