import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { prompt } from "./harness.mjs";
import { observe } from "./usage.mjs";
import { setupStack } from "./stack.mjs";

const install = process.env.ARMETIQ_PI_INSTALL;
const executable = install && resolve(install, process.platform === "win32" ? "pi.exe" : "pi");
const offline = { model: "eval-local/fixture", extensionsDir: resolve("src-tauri/src") };
const provider = "../../tools/autoresearch/fixtures/offline.js";

test("Pi reads the fixture and counts both turns plus the title", { skip: !process.env.ARMETIQ_PI_INSTALL }, async t => {
  const root = await mkdtemp(join(tmpdir(), "armetiq-pi-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10 }));
  await writeFile(join(root, "receipt.txt"), "received-373");
  const row = await prompt({
    cwd: root, prompt: "Read receipt.txt", extensions: ["token-tools.js", provider],
    env: { ARMETIQ_VAULT_EXE: "", ARMETIQ_CREDENTIAL_DIR: "" },
  }, root, offline, executable);
  assert.match(row.answer, /received-373/);
  assert.equal(row.agentTokens, 30);
  assert.equal(row.usage.cacheRead, 6);
});

test("direct stack reads reach the named Git checkout through the native helper", {
  skip: !install || !process.env.ARMETIQ_VAULT_EXE,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), "armetiq-stack-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10 }));
  const fixture = await setupStack("stack-direct-rename", root);
  fixture.extensions.push(provider);
  fixture.env.ARMETIQ_VAULT_EXE = "";
  fixture.env.ARMETIQ_CREDENTIAL_DIR = "";
  fixture.prompt = "Read courier-labels/src/labels.ts";
  const row = await prompt(fixture, root, offline, executable);
  assert.match(row.answer, /toUpperCase/);
});

test("live telemetry rejects a non-finite aggregate cost even if each turn has a finite receipt", () => {
  const meter = observe({ titleExpected: false });
  const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: { total: Number.MAX_VALUE } };
  const turn = { type: "message_end", message: { role: "assistant", stopReason: "stop", usage } };
  meter.record(turn);
  meter.record(turn);
  meter.record({ type: "agent_settled" });
  assert.throws(() => meter.finish(), /Incomplete/);
});

test("stack work cannot be scored without its final usage receipt", () => {
  const meter = observe();
  const notify = message => meter.record({ type: "extension_ui_request", method: "notify", message });
  const stack = data => notify("armetiq-stack-usage:" + JSON.stringify({ callId: "a", workerId: "lead", ...data }));
  notify('armetiq-bench-title-usage:{"phase":"ready"}');
  const usage = { input: 8, cacheRead: 20, cacheWrite: 1, output: 1 };
  meter.record({ type: "message_end", message: { role: "assistant", stopReason: "stop", usage: { ...usage, cost: { total: 0.1 } } } });
  meter.record({ type: "tool_execution_start", toolName: "repo_work", toolCallId: "a" });
  meter.record({ type: "tool_execution_end", toolName: "repo_work", toolCallId: "a" });
  stack({ phase: "started" });
  stack({ phase: "assistant", ...usage, costUsd: 0.2, complete: true });
  meter.record({ type: "agent_settled" });
  assert.throws(() => meter.finish(), /Incomplete/);
  stack({ phase: "ended", complete: true });
  meter.record({ type: "tool_execution_start", toolName: "repo_work", toolCallId: "b" });
  meter.record({ type: "tool_execution_end", toolName: "repo_work", toolCallId: "b", result: { details: { action: "replayed" } } });
  assert.equal(meter.finish().agentTokens, 60);
});
