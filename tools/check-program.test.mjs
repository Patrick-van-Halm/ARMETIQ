import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { installedServers } from "../src-tauri/src/lsp-servers.js";
import { findAstGrep } from "../src-tauri/src/structural-search.js";

// Pi supplies these imports in production. The direct execution path uses real child processes.
const source = new URL("../src-tauri/src/", import.meta.url);
const stubs = {
  typebox: "export const Type = new Proxy({}, { get: () => (value) => value });",
  "@earendil-works/pi-coding-agent": "export const createLocalBashOperations = () => ({ exec() { throw new Error('Unexpected shell'); } });",
};
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.startsWith(source.href) && Object.hasOwn(stubs, specifier)) {
      return next(`data:text/javascript,${encodeURIComponent(stubs[specifier])}`, context);
    }
    return next(specifier, context);
  },
});
const { registerWorkspaceTools } = await import(new URL("workspace-tools.js", source)).finally(() => hooks.deregister());

let check;
registerWorkspaceTools({ registerTool(tool) { if (tool.name === "check") check = tool; } });

async function run(t, args, signal) {
  const cwd = await mkdtemp(join(tmpdir(), "armetiq check "));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  await writeFile(join(cwd, "fixture.txt"), "workspace marker");
  return check.execute("check", args, signal, undefined, { cwd });
}

test("server and structural discovery reject workspace aliases and refresh PATH in order", async t => {
  const root = await mkdtemp(join(tmpdir(), "armetiq-path-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const [cwd, alias, first, last] = ["project", "alias", "first bin", "last"].map(name => join(root, name));
  await Promise.all([mkdir(cwd), mkdir(first), mkdir(last)]);
  await symlink(cwd, alias, "junction");
  const path = [cwd, alias, `"${first}"`, last].join(delimiter);
  const env = { ARMETIQ_LSP_TOOLS_DIR: join(root, "managed") };
  const file = (dir, name) => join(dir, process.platform === "win32" ? `${name}.exe` : name);
  const discover = () => [installedServers(cwd, path, env).python?.executable, findAstGrep(cwd, path)];
  const files = dir => [file(dir, "pyright-langserver"), file(dir, "ast-grep")];
  for (const dir of [cwd, last, first]) {
    await Promise.all(files(dir).map(entry => writeFile(entry, "", { mode: 0o755 })));
    assert.deepEqual(discover(), dir === cwd ? [undefined, undefined] : files(dir));
  }
  await Promise.all(files(first).map(entry => unlink(entry)));
  assert.deepEqual(discover(), files(last));
});

test("runs in the workspace with literal argv and reports the program exit and stderr", async (t) => {
  const literal = ["two words", "", 'a"b', "a&b|c", "$HOME", "%PATH%", "dir space\\\\", "*.mjs"];
  const script = "console.log(require('node:fs').readFileSync('fixture.txt','utf8')); console.log(JSON.stringify(process.argv.slice(1))); console.error('fixture failed'); process.exitCode = 7;";
  const result = await run(t, { program: process.execPath, args: ["-e", script, "--", ...literal] });
  assert.equal(result.details.exit_code, 7);
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /Exit 7 · failed/);
  assert.match(result.content[0].text, /workspace marker/);
  assert(result.content[0].text.includes(JSON.stringify(literal)));
  assert.match(result.content[0].text, /fixture failed/);
});

test("Windows npm runs via the installed Node CLI without a shell", { skip: process.platform !== "win32" }, async (t) => {
  const result = await run(t, { program: "npm", args: ["--version"] });
  assert.equal(result.details.exit_code, 0);
  assert.match(result.content[0].text, /\d+\.\d+\.\d+/);
});

test("rejects mixed and incomplete execution modes before launching", async () => {
  for (const args of [{ command: "echo", program: process.execPath }, { command: "echo", args: [] }, { args: [] }]) {
    const result = await check.execute("check", args);
    assert.equal(result.isError, true);
    assert.equal(result.details.exit_code, null);
    assert.match(result.content[0].text, /either command, or program/);
  }
});

test("reports a direct timeout and propagates abort without invoking the shell", { timeout: 10_000 }, async (t) => {
  const input = { program: process.execPath, args: ["-e", "setInterval(() => {}, 1000)"] };
  const timedOut = await run(t, { ...input, timeout: 0.1 });
  assert.equal(timedOut.isError, true);
  assert.equal(timedOut.details.exit_code, null);
  assert.match(timedOut.content[0].text, /Timed out after 0.1 seconds/);

  const abort = new AbortController();
  const reason = new Error("Check cancelled");
  const timer = setTimeout(() => abort.abort(reason), 300);
  t.after(() => clearTimeout(timer));
  await assert.rejects(run(t, input, abort.signal), (error) => error === reason);
});
