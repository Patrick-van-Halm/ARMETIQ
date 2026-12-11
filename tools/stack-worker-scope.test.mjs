import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { nestedMemberBlock } from "../src-tauri/src/stack-worker-scope.js";

test("workspace tools hand off nested paths but can inspect Git pointers", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "armetiq-worker-scope-"));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const pointer = "dependencies/team library";
  const workspace = "packages/vendor";
  mkdirSync(join(cwd, pointer), { recursive: true });
  symlinkSync(join(cwd, pointer), join(cwd, "alias"), "junction");
  const nestedMembers = [
    { path: pointer, address: "2:library", gitlink: true },
    { path: workspace, address: "3:vendor", gitlink: false },
  ];

  const tool = (toolName, input) => nestedMemberBlock({ toolName, input }, cwd, nestedMembers);
  const block = (name, input, address = "2:library") => {
    const result = tool(name, input);
    assert.equal(result?.block, true, JSON.stringify({ name, input }));
    assert.ok(result.reason.includes("HANDOFF TO " + address), result.reason);
  };
  for (const name of ["read", "ls", "grep", "find", "edit", "write"]) {
    block(name, { path: join(cwd, pointer, "..", "team library", "types.ts") });
  }
  block("read", { path: "README.md", more: [pointer + "/types.ts:5-7"] });
  block("write", { path: "alias/new/file.ts" });
  block("bash", { command: `git -C "${pointer}" status` });
  block("bash", { command: "touch " + pointer.replace(" ", "\\ ") + "/file" });
  block("bash", { command: `git diff -- "${pointer}" && touch "${pointer}/file"` });
  block("bash", { command: `git diff --submodule=diff -- "${pointer}"` });
  block("bash", { command: `git diff -- ${workspace}` }, "3:vendor");
  assert.equal(tool("read", { path: pointer + "-extra/types.ts" }), undefined);
  assert.equal(tool("git", { path: pointer }), undefined);
  for (const command of [
    `git submodule status -- "${pointer}"`,
    `git ls-tree HEAD -- "${pointer}"`,
    `git diff -- "${pointer}"`,
    `git diff "${pointer}"`,
    `echo "${pointer}-extra"`,
  ]) {
    assert.equal(tool("bash", { command }), undefined, command);
  }
});
