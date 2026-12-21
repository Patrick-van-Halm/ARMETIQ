import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { localPrefix } from "./context/local-adapter.mjs";
import { processes, readiness } from "./context/local.mjs";

const input = (tool, args) => ({
  type: "extension_ui_request", method: "input", title: localPrefix + JSON.stringify({ tool, args }),
});

async function trial(t, setup) {
  const root = await mkdtemp(join(tmpdir(), "armetiq-local-test-"));
  let fixture;
  t.after(async () => {
    try { await fixture?.dispose(); } finally { await rm(root, { force: true, recursive: true }); }
  });
  const extensionsDir = join(root, "extensions");
  await mkdir(extensionsDir);
  for (const file of ["wait-for.js", "process-status.js", "tool-exposure.js"]) {
    await copyFile(new URL(`../../../src-tauri/src/${file}`, import.meta.url), join(extensionsDir, file));
  }
  fixture = await setup({ root, extensionsDir, sandboxed: true });
  const tools = new Map();
  for (const [file, registration] of [["wait-for.js", "registerWaitFor"], ["process-status.js", "registerProcessStatus"]]) {
    const module = await import(pathToFileURL(join(extensionsDir, file)));
    module[registration]({ registerTool(tool) {
      assert.equal(tools.has(tool.name), false);
      tools.set(tool.name, tool);
    } });
  }
  const ui = { input: async title => (await fixture.reply({ type: "extension_ui_request", method: "input", title })).value };
  return { fixture, call: (name, args) => tools.get(name).execute("test", args, undefined, undefined, { ui }) };
}

const port = fixture => Number(/port (\d+)/u.exec(fixture.prompt)[1]);

test("sandboxed readiness only allows the assigned HEAD check through the staged registrations", async t => {
  const { fixture, call } = await trial(t, readiness[2]);
  const spare = await readiness[0]();
  t.after(spare.dispose);
  const args = { mode: "http", port: port(fixture), path: "/workers/ready", status: 202, timeoutMs: 4_000 };
  await assert.rejects(call("wait_for", { mode: "tcp", port: args.port, timeoutMs: 4_000 }), /exact local fixture lookup/u);
  for (const change of [{ port: port(spare) }, { path: "/workers/ready?extra" },
    { status: 503 }, { timeoutMs: 4_001 }, { method: "GET" }]) {
    await assert.rejects(call("wait_for", { ...args, ...change }), /exact local fixture lookup/u);
  }
  await assert.rejects(call("process_status", { port: args.port }), /exact local fixture lookup/u);
  assert.equal(await fixture.reply({ ...input("wait_for", args), method: "confirm" }), undefined);
  assert.equal(await spare.verify("ACCEPTING"), false);
  assert.equal(await fixture.verify("READY"), false);
  const ready = await call("wait_for", args);
  assert.equal(ready.details.state, "ready");
  assert.equal(ready.details.attempts, 3);
  assert.equal(await fixture.verify("READY"), true);
  await fixture.dispose();
  const closed = await fixture.reply(input("wait_for", args));
  assert.match(JSON.parse(closed.value).error, /exact local fixture lookup/u);
});

test("sandboxed process status reports the fixture listener owner without connecting", { skip: !["win32", "linux"].includes(process.platform) }, async t => {
  const { fixture, call } = await trial(t, processes[1]);
  const address = port(fixture);
  await assert.rejects(call("process_status", { port: address, pid: process.pid }), /exact local fixture lookup/u);
  await assert.rejects(call("process_status", { pid: process.pid }), /exact local fixture lookup/u);
  await assert.rejects(call("wait_for", { mode: "tcp", port: address }), /exact local fixture lookup/u);
  const result = await call("process_status", { port: address });
  assert.equal(result.details.state, "listening");
  assert.equal(typeof result.details.armetiq, "undefined");
  assert.equal(await fixture.verify(String(result.details.pid)), true);
});
