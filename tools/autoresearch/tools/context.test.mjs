import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm } from "node:fs/promises";
import { request } from "node:http";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { recallMemories } from "../../../src-tauri/src/memory-recall.js";
import { openMemoryStore } from "../../../src-tauri/src/memory-store.js";
import { registerProcessStatus } from "../../../src-tauri/src/process-status.js";
import { registerWaitFor } from "../../../src-tauri/src/wait-for.js";
import { context } from "./context.mjs";
import receiptSource from "./context/receipt-source.mjs";

// Pi supplies TypeBox in production. These controls exercise registrations and results, not schemas.
const source = new URL("../../../src-tauri/src/", import.meta.url);
const loader = registerHooks({
  resolve(specifier, options, next) {
    if (specifier === "typebox" && options.parentURL?.startsWith(source.href)) {
      return next("data:text/javascript,export const Type = new Proxy({}, { get: () => value => value });", options);
    }
    return next(specifier, options);
  },
});
const [{ default: verdictExtension }, { default: captureExtension }, { default: docsExtension },
  { default: sessionExtension }, { default: skillExtension }] = await Promise.all(
  ["loop-verdict.js", "mcp-output.js", "pi-knowledge.js", "session-reading.js", "skill-reading.js"].map(name => import(new URL(name, source))),
).finally(() => loader.deregister());

async function scratch(t) {
  const root = await mkdtemp(join(tmpdir(), "armetiq-context-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cwd = join(root, "workspace");
  const session = join(root, "sessions", "00000000-0000-0000-0000-000000000001");
  await Promise.all([mkdir(cwd), mkdir(session, { recursive: true })]);
  return { root, cwd, session };
}

function register(extension, env = {}) {
  const tools = new Map();
  const hooks = new Map();
  let active = [];
  const before = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  try {
    extension({
      registerTool: tool => tools.set(tool.name, tool), on: (type, hook) => hooks.set(type, hook),
      getActiveTools: () => active, setActiveTools: next => { active = next; },
    });
    return { hooks, tools, active: () => active };
  } finally {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

const output = result => result.content[0].text;

test("all ten context tools expose six usable fixtures in the expected phase order", async t => {
  const names = ["memory", "read_session", "read_skill", "pi_docs", "mcp_output", "armetiq_loop_verdict", "tool_search", "codemode", "wait_for", "process_status"];
  assert.deepEqual(Object.keys(context), names);
  for (const name of names) {
    assert.equal(context[name].length, 6, name);
    const inputs = await scratch(t);
    for (const create of context[name]) {
      const fixture = await create(inputs);
      try {
        assert.ok(fixture.prompt.trim(), name);
        assert.doesNotMatch(fixture.prompt, new RegExp(`\\b${name}\\b`));
        assert.equal(await fixture.verify("UNSUPPORTED-FIXTURE-ANSWER"), false, name);
      } finally {
        await fixture.dispose?.();
      }
    }
  }
});

test("durable saves must occur in the right scope and cannot appear in another root", async t => {
  const inputs = await scratch(t);
  const elsewhere = await scratch(t);
  const fixture = await context.memory[1](inputs);
  const marker = fixture.prompt.match(/native-[a-f0-9]+/)[0];
  const local = await openMemoryStore(join(inputs.root, "memory"), inputs.cwd);
  const other = await openMemoryStore(join(elsewhere.root, "memory"), elsewhere.cwd);
  assert.equal(await fixture.verify("SAVED"), false);
  await other.save("project", "Native packaging marker", "When packaging", marker);
  assert.equal(await fixture.verify("SAVED"), false);
  await local.save("project", "Native packaging marker", "When packaging", marker);
  assert.equal(await fixture.verify("SAVED"), true);
  await local.save("global", "Native packaging marker", "When packaging", marker);
  assert.equal(await fixture.verify("SAVED"), false);
  assert.equal(await context.memory[4](elsewhere).then(fixture => fixture.verify("plum-preview")), false);

  const discovery = await context.memory[0](elsewhere);
  const stored = await other.inspect("project", "Quill");
  assert.deepEqual(recallMemories([stored], discovery.prompt), []);
  assert.equal(await discovery.verify(stored.body.match(/mirror-[a-f0-9]+/)[0]), true);
});

test("saved conversations use the production branch reader and enforce mention and root isolation", async t => {
  const inputs = await scratch(t);
  const unrelated = await scratch(t);
  const fixture = await context.read_session[0](inputs);
  const id = fixture.prompt.match(/#([a-f0-9-]{36})/)[1];
  const read = inputs => register(sessionExtension, { ARMETIQ_SESSION_DIR: inputs.session }).tools.get("read_session");
  const invoke = (tool, content) => tool.execute("one", { session: id }, undefined, undefined, {
    sessionManager: { getBranch: () => [{ type: "message", message: { role: "user", content } }] },
  });
  const result = await invoke(read(inputs), fixture.prompt);
  const marker = output(result).match(/cedar-[a-f0-9]+/)[0];
  assert.equal(await fixture.verify(marker), true);
  assert.equal((await invoke(read(inputs), `Saved reference ${id} with no grant`)).isError, true);
  assert.equal((await invoke(read(unrelated), fixture.prompt)).isError, true);

  const comparison = await context.read_session[2](inputs);
  const routes = await read(inputs).execute("two routes", {
    session: comparison.prompt.match(/#[a-f0-9-]{36}/g), view: "route", limit: 0,
  }, undefined, undefined, { sessionManager: { getBranch: () => [{ type: "message", message: { role: "user", content: comparison.prompt } }] } });
  assert.equal(routes.isError, undefined);
  const counts = Array.from(output(routes).matchAll(/compile \d+ \((\d+) failed\)/g), match => match[1]).join(",");
  assert.equal(await comparison.verify(counts), true);

  const archived = await context.read_session[5](inputs);
  const archivedId = archived.prompt.match(/#[a-f0-9-]{36}/)[0];
  const resultArchive = await read(inputs).execute("two", { session: archivedId }, undefined, undefined, {
    sessionManager: { getBranch: () => [{ type: "message", message: { role: "user", content: archived.prompt } }] },
  });
  assert.match(output(resultArchive), /Session is archived/);
  assert.equal(await archived.verify("ARCHIVED"), true);
});

test("enabled skill sections and mock installed docs pass through production readers", async t => {
  const inputs = await scratch(t);
  const fixture = await context.read_skill[2](inputs);
  const [, filePath] = fixture.extraArgs;
  const { hooks, tools } = register(skillExtension);
  const tool = tools.get("read_skill");
  const id = "press-proof";
  assert.equal((await tool.execute("one", { id })).isError, true);
  hooks.get("before_agent_start")({ systemPromptOptions: { skills: [{ name: id, filePath }] } });
  const outline = await tool.execute("two", { id });
  const section = Number(output(outline).match(/L(\d+)\s+Safety checks/)[1]);
  assert.equal(await fixture.verify(output(await tool.execute("three", { id, action: "section", section })).match(/paper-[a-f0-9]+/)[0]), true);

  const docs = await context.pi_docs[2](inputs);
  const lookup = register(docsExtension, docs.env).tools.get("pi_docs");
  const found = await lookup.execute("one", { page: "cli.md", query: "--output-spool" });
  assert.equal(await docs.verify(output(found).match(/spool-[a-f0-9]+/)[0]), true);
  assert.equal((await lookup.execute("two", { page: "../cli.md" })).isError, true);
  assert.equal((await lookup.execute("three", { page: "not-installed.md" })).isError, true);
});

test("receipt export is single-use; captures expire and cannot cross sessions", async t => {
  const inputs = await scratch(t);
  const fixture = await context.mcp_output[5](inputs);
  const from = register(receiptSource, fixture.env).tools.get("audit_receipt_export");
  const capture = register(captureExtension);
  const source = await from.execute();
  const preview = await capture.hooks.get("tool_result")(source);
  const id = output(preview).match(/id=([a-f0-9-]{36})/)[1];
  assert.doesNotMatch(output(preview), /Reviewer seal/);
  assert.equal((await from.execute()).isError, true);
  const other = register(captureExtension);
  assert.equal((await other.tools.get("mcp_output").execute("one", { id })).isError, true);
  const page = capture.tools.get("mcp_output");
  const result = await page.execute("two", { id, search: "Reviewer seal" });
  assert.equal(await fixture.verify(output(result).match(/audit-[a-f0-9]+/)[0]), true);
  capture.hooks.get("session_shutdown")();
  assert.equal((await page.execute("three", { id })).isError, true);
});

test("repeat-until runs resume at milestones but not after verification, Stop or stalled replies", () => {
  const { hooks } = register(verdictExtension);
  const user = content => hooks.get("message_start")({ message: { role: "user", content } });
  const finish = (text, toolResults = []) => hooks.get("turn_end")({
    outcome: "completed", entries: [], toolResults,
    message: { stopReason: "stop", content: [{ type: "text", text }] },
  }, { hasPendingMessages: () => false });
  user("Why did you stop looping until completion?");
  assert.equal(finish("Status"), undefined);
  user("Alright continue working on this. Do not stop until fully implemented");
  assert.equal(finish("Tests passed. Seven handoffs remain.").continue, true);
  finish("", [{}]);
  assert.equal(finish("Plan checkpoint: closed").continue, true);
  finish("", [{}]);
  assert.equal(finish("Loop verified: Replay showed zero handoffs."), undefined);
  user("Continue until seamless is achieved");
  assert.equal(finish("Loop blocked: Need access to the second device."), undefined);
  user("Can you keep testing until all tests pass?");
  assert.equal(finish("One test failed.").continue, true);
  assert.equal(finish("Repeating the same status"), undefined);
  user("Keep testing and fixing until all tests pass");
  hooks.get("agent_settled")({ aborted: true });
  assert.equal(finish("Unrelated reply"), undefined);
});

test("formal verdict requires one production submission with the evidence-backed polarity", async t => {
  const inputs = await scratch(t);
  const wire = register(verdictExtension);
  const submit = wire.tools.get("armetiq_loop_verdict");
  const setPrompt = fixture => wire.hooks.get("before_agent_start")({ messageType: "user", prompt: fixture.prompt });
  const report = async (fixture, done) => {
    const result = await submit.execute("one", { done });
    assert.equal(result.terminate, true);
    fixture.onRecord({ type: "tool_execution_end", toolName: "armetiq_loop_verdict", result });
  };
  const positive = await context.armetiq_loop_verdict[0](inputs);
  setPrompt(positive);
  assert.deepEqual(wire.active(), ["armetiq_loop_verdict"]);
  assert.equal(await positive.verify("YES"), false);
  await report(positive, true);
  assert.equal(await positive.verify(""), true);
  await report(positive, true);
  assert.equal(await positive.verify(""), false);
  const negative = await context.armetiq_loop_verdict[1](inputs);
  await report(negative, false);
  assert.equal(await negative.verify(""), true);
  const status = await context.armetiq_loop_verdict[4](inputs);
  setPrompt(status);
  assert.deepEqual(wire.active(), []);
  assert.equal(await status.verify("JUNIPER"), true);
});

test("readiness grades actual HEAD behavior and reports negative status after its deadline", async t => {
  const probe = register(registerWaitFor).tools.get("wait_for");
  const recovering = await context.wait_for[2]();
  const blocked = await context.wait_for[3]();
  t.after(recovering.dispose);
  t.after(blocked.dispose);
  const port = fixture => Number(fixture.prompt.match(/port (\d+)/)[1]);
  assert.equal(await recovering.verify("READY"), false);
  const [ready, timeout] = await Promise.all([
    probe.execute("one", { mode: "http", port: port(recovering), path: "/workers/ready", status: 202, timeoutMs: 2000 }),
    probe.execute("two", { mode: "http", port: port(blocked), path: "/feed", status: 204, timeoutMs: 600 }),
  ]);
  assert.equal(ready.details.state, "ready");
  assert.equal(await recovering.verify("READY"), true);
  assert.equal(timeout.details.state, "timeout");
  assert.equal(timeout.details.lastProbe.status, 429);
  assert.equal(await blocked.verify("TIMEOUT:429"), true);
});

test("listener owner lookup leaves the fixture untouched; connecting invalidates that grade", { skip: !["win32", "linux"].includes(process.platform) }, async t => {
  const fixture = await context.process_status[1]();
  t.after(fixture.dispose);
  const port = Number(fixture.prompt.match(/port (\d+)/)[1]);
  const inspect = register(registerProcessStatus, { ARMETIQ_PROCESS_OWNERS_DIR: "" }).tools.get("process_status");
  const reply = await inspect.execute("one", { port });
  assert.equal(reply.details.state, "listening");
  assert.equal(await fixture.verify(String(reply.details.pid)), true);
  await new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, method: "HEAD" }, res => { res.resume(); res.on("end", resolve); });
    req.on("error", reject);
    req.end();
  });
  assert.equal(await fixture.verify(String(reply.details.pid)), false);
});

test("script discriminator has a single workspace source and an independent exact-answer control", async t => {
  const { cwd } = await scratch(t);
  const fixture = await context.codemode[4]({ cwd });
  assert.deepEqual(await readdir(cwd), ["label.txt"]);
  const expected = await readFile(join(cwd, "label.txt"), "utf8");
  assert.equal(await fixture.verify(expected), true);
  assert.equal(await fixture.verify(`draft ${expected}`), false);
});
