import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { prompt } from "../harness.mjs";
import { jobsFor } from "../catalog.mjs";
import { setupTool } from "./index.mjs";

const extensionsDir = resolve("src-tauri/src");
const install = process.env.ARMETIQ_PI_INSTALL;
const executable = join(install ?? ".", process.platform === "win32" ? "pi.exe" : "pi");
const offline = fileURLToPath(new URL("./delegation/offline.mjs", import.meta.url));

async function setup(t, name, index) {
  const root = await mkdtemp(join(tmpdir(), "armetiq-delegation-"));
  const session = join(root, "session");
  let fixture;
  t.after(async () => {
    try { await fixture?.dispose?.(); }
    finally { await rm(root, { recursive: true, force: true, maxRetries: 10 }); }
  });
  await mkdir(session);
  const job = jobsFor(index === 5 ? "holdout" : "dev", `tool:${name}`)[index % 5];
  fixture = await setupTool(job, root, extensionsDir, executable, session);
  return { fixture, root };
}

const line = async (cwd, ...path) => (await readFile(join(cwd, ...path), "utf8")).trim();
const run = ({ fixture, root }, target) => prompt({
  ...fixture, target, env: { ...fixture.env, ARMETIQ_VAULT_EXE: "", ARMETIQ_CREDENTIAL_DIR: "" },
  extraExtensions: [...fixture.extraExtensions ?? [], offline],
}, root, { model: "delegation-local/operations", extensionsDir }, executable);

test("subagent and repo work verifiers require the requested output file, not just its receipt", async t => {
  for (const [tool, source, dest, key] of [
    ["subagent", ["queue.txt"], ["handoff.txt"], "copied"],
    ["repo_work", ["courier-labels", "intake.txt"], ["courier-labels", "forwarding.txt"], "forwarded"],
  ]) {
    const { fixture: { cwd, verify } } = await setup(t, tool, 1);
    const value = await line(cwd, ...source);
    assert.equal(await verify({ [key]: value }), false);
    await writeFile(join(cwd, ...dest), value + "\n");
    assert.equal(await verify({ [key]: value }), true);
    assert.equal(await verify({ [key]: "wrong checkout" }), false);
  }
});

test("repo steer verifies the updated task outcome, not the original alone", async t => {
  const { fixture } = await setup(t, "repo_steer", 5);
  const certificate = await line(fixture.cwd, "courier-labels", "certificate.txt");
  const suffix = fixture.prompt.match(/release suffix (handoff-[0-9a-f]+)/)[1];
  const file = join(fixture.cwd, "courier-labels", "final.txt");
  await writeFile(file, `${suffix}\n${certificate}\n`);
  assert.equal(await fixture.verify({ certificate, suffix }), false);
  await writeFile(file, `${certificate}\n${suffix}\n`);
  assert.equal(await fixture.verify({ certificate, suffix }), true);
});

test("worker question fixtures route the fact to its owner and cancel out-of-scope requests", async t => {
  const { fixture } = await setup(t, "ask_orchestrator", 1);
  const event = to => ({ type: "extension_ui_request", method: "input", title: `armetiq-subagent-question:${JSON.stringify({ question: "Verified ledger?", to })}` });
  const { value } = fixture.reply(event("9"));
  assert.equal(await fixture.verify({ ledger: value }), true);
  assert.equal(await fixture.verify({ ledger: "draft" }), false);
  assert.deepEqual(fixture.reply(event("3")), { cancelled: true });
  assert.equal(fixture.reply({ ...event("9"), method: "select" }), undefined);
});

test("offline Pi worker role receives the actual roster and broker reply", { skip: !install }, async t => {
  for (const tool of ["list_agents", "ask_orchestrator"]) {
    const attempt = await setup(t, tool, 0);
    const { answer } = await run(attempt, tool);
    assert.equal(await attempt.fixture.verify(answer), true, answer);
    assert.equal(await attempt.fixture.verify('{"peer":"11","deployment":"guessed"}'), false);
  }
});

test("offline checkout routing discovers and calls the approved MCP server", { skip: !install || !process.env.ARMETIQ_VAULT_EXE }, async t => {
  for (const index of [0, 1]) {
    const attempt = await setup(t, "checkout_mcp", index);
    const { answer } = await run(attempt, "checkout_mcp");
    assert.equal(await attempt.fixture.verify(answer), true, answer);
    assert.equal(await attempt.fixture.verify('{"receipt":"from the wrong service"}'), false);
  }
});
