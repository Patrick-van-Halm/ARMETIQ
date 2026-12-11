import assert from "node:assert/strict";
import { test } from "node:test";
import { shellLookup } from "../src-tauri/src/shell-lookup.js";

test("lookup-only shell commands name the tool that replaces them", () => {
  // Commands workers ran in the Phase 7 benchmark rows.
  assert.deepEqual(shellLookup("pwd; git status --short --branch; ls -la"), ["git", "ls"]);
  assert.deepEqual(shellLookup("git status --short -- signature.txt; cat signature.txt"), ["git", "read"]);
  assert.deepEqual(shellLookup("cd /repo && cat track.txt; printf '--- check ---'; cat signature.txt"), ["read"]);
  assert.deepEqual(shellLookup("rg -n loaderSm src"), ["grep"]);
  assert.deepEqual(shellLookup("git branch --show-current; git rev-parse --abbrev-ref --symbolic-full-name '@{upstream}'; git rev-list --left-right --count HEAD...@{upstream}"), ["git"]);
  assert.deepEqual(shellLookup("git rev-list --left-right --count '@{upstream}...HEAD'"), ["git"]);
});

test("program runs, writes, pipes and remote lookups stay in the shell", () => {
  for (const command of [
    "./steering preflight", "npm test", "npm pkg get dependencies.on-headers", "npm pkg set dependencies.on-headers=~1.1.0", "git commit -m x",
    "gh pr view 61", "git remote -v", "git rev-parse HEAD", "git rev-list --count main..topic", "git branch -D topic", "git status && git add .", "cat a.txt | grep x", "cat a > b",
    "find . -name '*.tmp' -delete", "git log --output=log.txt", "echo $(cat a)", "pwd", "",
  ]) assert.equal(shellLookup(command), undefined, command);
});
