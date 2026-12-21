import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { openMemoryStore } from "../src-tauri/src/memory-store.js";
import { checkoutRouter } from "../src-tauri/src/stack-checkout.js";

const install = process.env.ARMETIQ_PI_INSTALL;
const source = (name) => JSON.stringify(new URL(`../src-tauri/src/${name}.js`, import.meta.url).href);

async function runFixture(t, setup, body) {
  const root = await mkdtemp(join(tmpdir(), "armetiq-file-recovery-"));
  t.after(() => rm(root, { force: true, recursive: true, maxRetries: 5 }));
  const cleanup = await setup(root);
  try {
    await writeFile(join(root, "fixture.js"), `import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
${body}
`);
    const run = spawnSync(join(install, process.platform === "win32" ? "pi.exe" : "pi"), [
      "--agent-dir", join(root, "agent"), "--no-extensions", "--no-mcp", "--no-session",
      "--no-context-files", "--no-skills", "--no-prompt-templates", "-e", "fixture.js", "--list-models",
    ], { cwd: root, encoding: "utf8", timeout: 20_000 });
    assert.ifError(run.error);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /FILE_RECOVERY_OK/, `${run.stdout}\n${run.stderr}`);
  } finally {
    await cleanup?.();
  }
}

test("checkout discovery prunes nested members and verification logs recover through an opaque read handle", { skip: !install }, async (t) => {
  const fixture = await mkdtemp(join(tmpdir(), "armetiq-checkout-verification-"));
  const root = join(fixture, "checkout");
  const memory = join(fixture, "memory");
  const nested = "nested [one]";
  const member = { path: root };
  const router = checkoutRouter({
    members: [member], addresses: ["1:repo"], skills: [[]],
    async prepare() {
      return {
        identity: root, scope: { nested: [{ path: nested, address: "2:nested" }], skills: [] },
        launch: {
          executable: join(install, process.platform === "win32" ? "pi.exe" : "pi"), cwd: root,
          env: { ...process.env, ARMETIQ_MEMORY_DIR: memory },
          args: [
            "--agent-dir", join(root, "agent"), "--no-session", "--no-approve", "--no-extensions", "--no-mcp",
            "--no-context-files", "--no-skills", "--no-prompt-templates", "--tools", "+grep,+find",
            "-e", fileURLToPath(new URL("../src-tauri/src/stack-checkout-runtime.js", import.meta.url)),
            "-e", fileURLToPath(new URL("../src-tauri/src/token-tools.js", import.meta.url)),
          ],
        },
      };
    },
  });
  t.after(async () => {
    router.close();
    await rm(fixture, { force: true, recursive: true, maxRetries: 5 });
  });
  await mkdir(root);
  const git = spawnSync("git", ["init", "-q"], { cwd: root, encoding: "utf8" });
  assert.equal(git.status, 0, git.stderr);
  await mkdir(join(root, "node_modules"));
  await symlink(fileURLToPath(new URL("../node_modules/typescript", import.meta.url)), join(root, "node_modules", "typescript"),
    process.platform === "win32" ? "junction" : "dir");
  await writeFile(join(root, "tsconfig.json"), JSON.stringify({ files: ["verify.ts"] }));
  await writeFile(join(root, "verify.ts"), "const value: number = 1;\n");
  await mkdir(join(root, nested));
  await writeFile(join(root, "parent.txt"), "scoped needle\n");
  await writeFile(join(root, nested, "nested.txt"), "scoped needle\n");
  const call = (name, args) => router.call(member, name, args, AbortSignal.timeout(15_000));
  const checkSearch = (result) => {
    assert.equal(result.isError, false, result.content[0].text);
    assert.match(result.content[0].text, /parent\.txt/);
    assert.doesNotMatch(result.content[0].text, /nested\.txt/);
  };
  checkSearch(await call("grep", { pattern: "scoped needle", options: ["--no-ignore", "--glob=*.txt"] }));
  checkSearch(await call("find", { pattern: "*.txt" }));
  const script = "for (let i=0;i<600;i++) console.log('recovery marker '+i+' '+'.'.repeat(100))";
  const check = await call("check", { program: "node", args: ["-e", script] });
  assert.equal(check.details.exit_code, 0, check.content[0].text);
  const bash = await call("bash", { command: `node -e "${script}"` });
  assert.equal(bash.structuredContent?.exit_code, 0, bash.content[0].text);
  for (const result of [check, bash]) {
    const reference = result.content[0].text.match(/Full log: (checkout-log-[a-f0-9-]+\.txt)/)?.[1];
    assert.ok(reference, result.content[0].text);
    const recovered = await call("read", { path: reference, offset: 301, limit: 1 });
    assert.match(recovered.content[0].text, /recovery marker 300/);
  }
  assert.match((await call("read", { path: `${nested}/nested.txt` })).content[0].text, /HANDOFF TO 2:nested/);
  const changed = await call("bash", {
    command: `node -e "require('node:fs').writeFileSync('verify.ts', 'const value: number = String(1);')"`,
  });
  assert.equal(changed.structuredContent?.exit_code, 0, changed.content[0].text);
  assert.match(changed.content.map(({ text }) => text).join("\n"), /verify\.ts:1:\d+ TS2322/);
  const store = await openMemoryStore(memory, root);
  await store.save("global", "Global note", "When testing global memory", "Not for checkout tools.");
  await store.save("project", "Project note", "When testing project memory", "Available to this checkout.");
  const notes = (await call("memory", { operation: "list" })).content[0].text;
  assert.match(notes, /Project note/);
  assert.doesNotMatch(notes, /Global note/);
});

test("stack file mentions edit shared guidance, not a checkout or private stack data", { skip: !install }, async (t) => {
  await runFixture(t, async (root) => {
    await mkdir(join(root, "groups", "feature"), { recursive: true });
    const members = ["client", "api"].map((path) => ({ path, target: { kind: "local" } }));
    await writeFile(join(root, "groups", "feature", "group.json"), JSON.stringify({ members }));
    await mkdir(join(root, "notes"));
    await writeFile(join(root, "notes", "guide.md"), "first\nsecond");
    await symlink(join(root, "groups"), join(root, "alias"), "junction");
    await writeFile(join(root, "AGENTS.md"), "Check viewer core");
    await writeFile(join(root, "stack.json"), "private");
    await writeFile(join(root, ".env.local"), "secret");
  }, `
import workspace from ${source("stack-workspace")};
import { resolve } from "node:path";
export default async function () {
  process.env.ARMETIQ_STACK_MANIFEST = resolve("groups/feature/group.json");
  const tools = new Map(), events = new Map();
  workspace({ registerTool: tool => tools.set(tool.name, tool), on: (name, fn) => events.set(name, [...(events.get(name) ?? []), fn]), getActiveTools: () => [] });
  for (const input of events.get("input")) await input({ text: "@AGENTS.md" }, { ui: { notify: assert.fail } });
  const call = (name, args) => tools.get(name).execute("fixture", args);
  const result = await call("read", { path: "@AGENTS.md", more: ["notes/guide.md:2-2"] });
  const text = result.content.map(block => block.text).join(" ");
  assert.match(text, /Check viewer core/);
  assert.match(text, /2: second/);
  await call("write", { path: "notes/guide.md", content: "updated" });
  assert.equal(await readFile("notes/guide.md", "utf8"), "updated");
  const change = { oldText: "viewer core", newText: "all dependants" };
  for (const path of ["stack.json", ".env.local", "groups/feature/group.json", "alias/feature/group.json", "notes/../stack.json", "../AGENTS.md"]) {
    assert.equal((await call("read", { path })).isError, true);
  }
  assert.equal((await call("edit", { path: "AGENTS.md", edits: [change, { ...change, path: "stack.json" }] })).isError, true);
  assert.equal(await readFile("AGENTS.md", "utf8"), "Check viewer core");
  await call("edit", { path: "AGENTS.md", edits: [change] });
  assert.equal(await readFile("AGENTS.md", "utf8"), "Check all dependants");
  console.log("FILE_RECOVERY_OK");
}
`);
});

test("edit retries skip only a verified postimage and mismatches show bounded target context", { skip: !install }, async (t) => {
  await runFixture(t, (root) => writeFile(join(root, "first.txt"), "counter = 0\r\n"), `
import { registerFileTools } from ${source("file-tools")};
export default async function () {
  let tool;
  registerFileTools({ registerTool(candidate) { if (candidate.name === "edit") tool = candidate; } }, process.cwd());
  const edit = (edits) => tool.execute("fixture", { path: "first.txt", edits });
  // The old anchor still exists after the write; replaying it would append another exclamation mark.
  const first = { oldText: "counter = 0", newText: "counter = 0!" };
  const second = { path: "second.txt", oldText: "export const value = 0", newText: "export const value = 1" };
  await assert.rejects(edit([first, second]), /Earlier files: Successfully replaced.*first.txt/);
  await writeFile("second.txt", "Authorization: SYNTHETIC_SECRET\\n  export const value = 2\\n" + "x".repeat(2_000));
  await assert.rejects(edit([{ newText: first.newText, oldText: first.oldText }, second]), ({ message }) => {
    assert.match(message, /Already applied in first.txt; file unchanged/);
    assert.match(message, /2:   export const value = 2/);
    assert.match(message, /Authorization: REDACTED/);
    assert.doesNotMatch(message, /SYNTHETIC_SECRET/);
    assert.ok(message.length < 1_000);
    return true;
  });
  assert.equal(await readFile("first.txt", "utf8"), "counter = 0!\\r\\n");
  await writeFile("first.txt", "unrelated\\r\\n");
  await assert.rejects(edit([first]), /Could not find the exact text/);
  await writeFile("second.txt", "export const value = 1\\n");
  await assert.rejects(edit([second]), /Could not find the exact text/);
  console.log("FILE_RECOVERY_OK");
}
`);
});

test("checkout log grep rejects a PATH directory that resolves inside the checkout", { skip: !install }, async (t) => {
  await runFixture(t, async (root) => {
    const bin = join(root, "checkout", "bin");
    await mkdir(bin, { recursive: true });
    await mkdir(join(root, "logs"));
    await writeFile(join(root, "logs", "watch.txt"), "watch marker\n");
    await writeFile(join(bin, process.platform === "win32" ? "rg.exe" : "rg"), "not a trusted executable\n", { mode: 0o755 });
    await symlink(bin, join(root, "alias"), process.platform === "win32" ? "junction" : "dir");
  }, `
import { join } from "node:path";
import { checkoutLogReference } from ${source("run-output")};
import { registerDiscoveryTools } from ${source("token-tools")};
export default async function () {
  const root = process.cwd();
  process.env.PATH = join(root, "alias");
  process.env.ARMETIQ_STACK_DIRECT = "1";
  const reference = checkoutLogReference(join(root, "logs", "watch.txt"));
  let grep;
  registerDiscoveryTools({ registerTool(tool) { if (tool.name === "grep") grep = tool; } }, join(root, "checkout"));
  const result = await grep.execute("fixture", { path: reference, pattern: "watch marker" });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /^Ripgrep not found\./);
  console.log("FILE_RECOVERY_OK");
}
`);
});

const rg = process.env.PATH?.split(delimiter).some((dir) =>
  existsSync(join(dir, process.platform === "win32" ? "rg.exe" : "rg")));
const canDenyRead = process.platform === "win32" || process.getuid?.() !== 0;

test("ripgrep keeps only scoped hits and reports unreadable files, not a clean no-match", { skip: !install || !rg || !canDenyRead }, async (t) => {
  await runFixture(t, async (root) => {
    const scope = join(root, "scope");
    const denied = join(scope, "locked.txt");
    await mkdir(scope);
    await Promise.all([
      writeFile(join(scope, "ok.txt"), "before\nNEEDLE[1]\nafter\n\nmore before\nNEEDLE[1]\nmore after\n"),
      writeFile(join(scope, "exclude.md"), "NEEDLE[1]"),
      writeFile(join(scope, "regex-lookalike.txt"), "NEEDLE1"),
      writeFile(join(root, "outside.txt"), "NEEDLE[1]"),
      writeFile(denied, "NEEDLE[1]"),
    ]);
    if (process.platform !== "win32") {
      await chmod(denied, 0);
      return;
    }
    const locks = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      "$lock=[IO.File]::Open('locked.txt','Open','Read','None'); 'locked'; [void][Console]::ReadLine(); $lock.Dispose()"],
    { cwd: scope });
    const exited = once(locks, "exit");
    locks.stderr.resume();
    try {
      const [ready] = await Promise.race([once(locks.stdout, "data"), exited]);
      assert.match(String(ready), /locked/);
    } catch (error) {
      locks.kill();
      await exited;
      throw error;
    }
    return async () => { locks.stdin.end(); await exited; };
  }, `
import { isRipgrepReadError, searchWithRipgrep } from ${source("ripgrep-options")};
import tokenTools from ${source("token-tools")};
export default async function () {
  let tool;
  tokenTools({ on() {}, registerTool(candidate) { if (candidate.name === "grep") tool = candidate; } });
  const params = { path: "scope", pattern: "needle[1]", literal: true, ignoreCase: true, glob: "./*.txt", context: 1, limit: 10 };
  const search = (args) => tool.execute("fixture", { ...params, ...args });
  const text = (result) => result.content[0].text;
  const partial = await search({});
  assert.ok(!partial.isError, text(partial));
  assert.match(text(partial), /scope[\\\\/]ok\\.txt-1- before[\\s\\S]*ok\\.txt:2: NEEDLE\\[1\\][\\s\\S]*ok\\.txt-3- after/);
  assert.match(text(partial), /Partial search:[\\s\\S]*locked\\.txt/);
  assert.doesNotMatch(text(partial), /outside|exclude|regex-lookalike/);
  // Pi may stop before it encounters the locked file at low limits; test the fallback limit directly.
  const limited = await searchWithRipgrep({ ...params, limit: 1 }, process.cwd());
  assert.ok(!limited.isError, text(limited));
  assert.match(text(limited), /ok\\.txt-1- before[\\s\\S]*ok\\.txt:2: NEEDLE\\[1\\][\\s\\S]*ok\\.txt-3- after/);
  assert.match(text(limited), /1 matches limit reached[\\s\\S]*Partial search/);
  assert.doesNotMatch(text(limited), /ok\\.txt:6:/);
  const compact = await search({ limit: 1, options: ["-l"] });
  assert.ok(!compact.isError, text(compact));
  assert.match(text(compact), /ok\\.txt[\\s\\S]*Partial search/);
  await assert.rejects(search({ pattern: "no such text" }), ({ message }) => isRipgrepReadError(message));
  await assert.rejects(search({ literal: false, pattern: "[" }), ({ message }) => /regex parse error/i.test(message) && !isRipgrepReadError(message));
  console.log("FILE_RECOVERY_OK");
}
`);
});
