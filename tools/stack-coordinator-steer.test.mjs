import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";

const source = new URL("../src-tauri/src/", import.meta.url);
const coordinator = new URL("stack-coordinator.js", source).href;
const moduleUrl = (code) => `data:text/javascript,${encodeURIComponent(code)}`;
// Keep the real result and trace helpers, but never start a checkout broker or Pi worker.
const fakeWorker = moduleUrl(`
  export * from ${JSON.stringify(new URL("stack-worker.js", source).href)};
  export const workers = new Map();
  export async function invokeHelper() { return { text: "" }; }
  export async function loadRepositoryInstructions() { return ""; }
  export function delegate({ repo }, prompt, _model, _level, signal, run) {
    const { onReady } = run;
    const { promise, resolve, reject } = Promise.withResolvers();
    const messages = [];
    function acceptPrompt(error) {
      onReady?.(async (message) => {
        messages.push(message);
        if (error) throw error;
        return { disposition: "queued" };
      });
    }
    workers.set(prompt === "Finish the fixture task" ? repo : prompt, { resolve, reject, signal, messages, acceptPrompt, run });
    return promise.then((answer) => {
      signal.throwIfAborted();
      return answer;
    });
  }
`);
// Pi normally supplies TypeBox. This harness dispatches already validated tool arguments.
const schemas = moduleUrl("export const Type = new Proxy({}, { get: () => (value) => value ?? {} });");
const imports = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === coordinator && specifier === "./stack-worker.js") return next(fakeWorker, context);
    if (context.parentURL?.startsWith(source.href) && specifier === "typebox") return next(schemas, context);
    return next(specifier, context);
  },
});
const [{ default: registerCoordinator }, { workers }] = await Promise.all([
  import(coordinator), import(fakeWorker),
]).finally(() => imports.deregister());

const repos = ["1:alpha", "2:beta"];

async function fixture(t, model = { name: "Fixture" }, workspace) {
  const root = await mkdtemp(join(tmpdir(), "armetiq-stack-steer-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  const manifest = join(root, "stack.json");
  await writeFile(manifest, JSON.stringify({
    members: ["alpha", "beta"].map((label) => ({ label, path: join(root, label), target: { kind: "local" } })),
  }));
  const previous = { manifest: process.env.ARMETIQ_STACK_MANIFEST, skills: process.env.ARMETIQ_STACK_SKILLS };
  process.env.ARMETIQ_STACK_MANIFEST = manifest;
  delete process.env.ARMETIQ_STACK_SKILLS;

  const listeners = new Map();
  const tools = new Map();
  const sent = [];
  const branch = [];
  const ctx = {
    model,
    sessionManager: { getBranch: () => branch },
    ui: { notify() {} },
    signal: new AbortController().signal,
    hasPendingMessages: () => false,
  };
  async function emit(name, event = {}) {
    const results = [];
    for (const listener of listeners.get(name) ?? []) results.push(await listener(event, ctx));
    return results;
  }
  registerCoordinator({
    on(name, listener) {
      const entries = listeners.get(name) ?? [];
      entries.push(listener);
      listeners.set(name, entries);
    },
    registerTool: (tool) => tools.set(tool.name, tool),
    getThinkingLevel: () => "off",
    appendEntry: (customType, data) => branch.push({ type: "custom", customType, data }),
    sendMessage: (message) => sent.push(message),
  }, workspace);
  t.after(async () => {
    await emit("session_shutdown");
    workers.clear();
    for (const [key, value] of [["ARMETIQ_STACK_MANIFEST", previous.manifest], ["ARMETIQ_STACK_SKILLS", previous.skills]]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  assert.equal((await emit("input"))[0].action, "continue");
  await emit("agent_start");
  await emit("turn_start");
  function start(input) {
    return tools.get("repo_work").execute(input.prompt, input, new AbortController().signal, undefined, ctx);
  }
  return {
    root,
    emit,
    sent,
    branch,
    execute: (repo) => start({ repo, prompt: "Finish the fixture task" }),
    start,
    steer(repo, message, id) {
      const tool = tools.get("repo_steer");
      assert.ok(tool, "the coordinator registers repo_steer");
      return tool.execute("steer", { repo, message, id }, new AbortController().signal, undefined, ctx);
    },
  };
}

test("a mentioned project skill streams only to the missing checkout for this request", async (t) => {
  let fail = false;
  const run = await fixture(t, undefined, {
    load: () => undefined, register: () => undefined, pending: () => undefined,
    async readSkill(repo, { id, startChar }) {
      assert.equal(repo, repos[0]);
      assert.equal(id, 1);
      if (fail && startChar) return { isError: true, content: [{ text: "Disconnected" }] };
      const page = startChar === 0 ? "Use " : "spacing.";
      return { content: [{ text: `design — SKILL.md\n\n${page}` }], details: { nextStartChar: startChar ? null : 4 } };
    },
  });
  process.env.ARMETIQ_STACK_SKILLS = join(run.root, "skills.json");
  await writeFile(process.env.ARMETIQ_STACK_SKILLS, JSON.stringify([[{ name: "design", share_with: [1] }], []]));
  const [input] = await run.emit("input", { text: "Use /skill:design", source: "rpc" });
  assert.match(input.text, /2:beta:\nUse spacing\.$/);
  await run.execute(repos[0]);
  await run.execute(repos[1]);
  await setImmediate();
  assert.ok(workers.has(repos[0]));
  assert.ok(workers.has(`Finish the fixture task\n\n${input.text.split("\n\n")[1]}`));
  for (const worker of workers.values()) worker.resolve("done");
  await setImmediate();
  await run.emit("input", { text: "Unrelated task", source: "rpc" });
  await run.execute(repos[1]);
  await setImmediate();
  assert.ok(workers.has(repos[1]));
  workers.get(repos[1]).resolve("done");
  fail = true;
  const [blocked] = await run.emit("input", { text: "Use /skill:design", source: "rpc" });
  assert.equal(blocked.action, "handled");
});

test("stack guidance follows linked checkouts and refreshes on each new request", async (t) => {
  const { root, emit } = await fixture(t);
  const guidance = join(root, "AGENTS.md");
  async function prompt() {
    assert.equal((await emit("input"))[0].action, "continue");
    return (await emit("before_agent_start"))[0].systemPrompt;
  }
  await writeFile(guidance, "Repin beta after alpha changes.");
  assert.match(await prompt(), /Repin beta/);

  const group = join(root, "groups", "feature");
  await mkdir(group, { recursive: true });
  process.env.ARMETIQ_STACK_MANIFEST = join(group, "group.json");
  await copyFile(join(root, "stack.json"), process.env.ARMETIQ_STACK_MANIFEST);
  assert.match(await prompt(), /Repin beta/);
  await rm(guidance);
  assert.doesNotMatch(await prompt(), /Repin beta/);
});

const pending = Symbol("pending tool call");
const observe = (call) => Promise.race([call, setImmediate(pending)]);

async function assertReleased(call) {
  const result = await observe(call);
  assert.notEqual(result, pending, "repo_work should return before its worker finishes");
  assert.equal(result.isError, false);
  assert.equal(result.details.action, "started");
  assert.equal(result.details.reason, "background");
  return result.details.subagent.id;
}

async function assertReport({ emit }, repo, id) {
  const worker = workers.get(repo);
  assert.ok(worker, `worker for ${repo} started`);
  assert.equal(worker.signal.aborted, false, "steer must not cancel the worker");
  const answer = `Independent result for ${repo}`;
  worker.resolve(answer);
  const [delivery] = await emit("turn_end", { entries: [], toolResults: [] });
  assert.equal(delivery?.entries.length, 1, "one final report must reach the active coordinator turn");
  const [report] = delivery.entries;
  assert.equal(report.customType, "armetiq-subagent");
  assert.equal(report.details.subagent.id, id);
  assert.equal(report.details.report.status, "finished");
  assert.ok(report.content.endsWith(answer));
}

async function nextReport(run) {
  const [delivery] = await run.emit("turn_end", { entries: [], toolResults: [] });
  assert.equal(delivery.continue, true);
  assert.equal(delivery.entries.length, 1);
  return delivery.entries[0];
}

test("stack completion keeps nested worker transcripts redacted in reports and recovery checkpoints", async (t) => {
  const run = await fixture(t);
  const { branch } = run;
  await run.execute(repos[0]);
  await setImmediate();
  const worker = workers.get(repos[0]);
  worker.run.transcript.push({ role: "tool", text: "subagent {}", subagent: {
    id: "1", model: "Fixture", transcript: [{ role: "assistant", text: "Authorization: Bearer private-fixture-token" }],
  } });
  worker.resolve("Verified result");
  const result = await nextReport(run);
  const { subagent } = result.details;
  assert.equal(subagent.repo, "alpha");
  assert.equal(subagent.transcript[0].subagent.transcript[0].text, "Authorization: REDACTED");
  assert.deepEqual(branch.at(-1).data.subagent, subagent);
  assert.doesNotMatch(JSON.stringify({ result, branch }), /private-fixture-token/);
});

async function assertNoRepeat({ emit, sent }) {
  assert.deepEqual(await emit("agent_before_settle", { entries: [] }), [undefined]);
  await emit("agent_settled", { aborted: false });
  assert.deepEqual(sent, []);
}

test("repo calls return immediately and each worker reports once across follow-up and steer", { timeout: 5000 }, async (t) => {
  const run = await fixture(t);
  const calls = repos.map(run.execute);
  await setImmediate();
  assert.deepEqual([...workers.keys()], repos);
  await run.emit("input", { streamingBehavior: "followUp" });
  const ids = await Promise.all(calls.map(assertReleased));
  await run.emit("input", { streamingBehavior: "steer" });
  for (const [index, repo] of repos.entries()) await assertReport(run, repo, ids[index]);
  await assertNoRepeat(run);
});

test("Haiku can dispatch sequential MCP calls before either checkout reports", { timeout: 5000 }, async (t) => {
  const run = await fixture(t, { provider: "claude-code", id: "claude-haiku-5-5", name: "Haiku" });
  const first = await run.execute(repos[0]);
  const second = await run.execute(repos[1]);
  assert.equal(first.details.reason, "background");
  assert.equal(second.details.reason, "background");
  await setImmediate();
  await assertReport(run, repos[1], second.details.subagent.id);
  await assertReport(run, repos[0], first.details.subagent.id);
  await assertNoRepeat(run);
});

test("Claude receives completion and timeout reports without keeping MCP calls open", { timeout: 5000 }, async (t) => {
  const run = await fixture(t, { provider: "claude-code", id: "claude-sonnet-5-5" });
  const calls = await Promise.all(repos.map((repo) => observe(run.execute(repo))));
  for (const call of calls) assert.notEqual(call, pending);
  await assertReport(run, repos[0], calls[0].details.subagent.id);
  const waiting = run.emit("turn_end", { entries: [], toolResults: [] });
  workers.get(repos[1]).reject(new Error("The Pi worker timed out."));
  const [delivery] = await waiting;
  assert.equal(delivery.continue, true);
  const [report] = delivery.entries;
  assert.equal(report.details.subagent.id, calls[1].details.subagent.id);
  assert.equal(report.details.report.status, "failed");
  assert.match(report.content, /timed out/);
  await assertNoRepeat(run);
});

test("steer during tool-call streaming also releases the upcoming repo call without cancelling its worker", { timeout: 5000 }, async (t) => {
  const run = await fixture(t);
  const [repo] = repos;
  await run.emit("input", { streamingBehavior: "steer" });
  const id = await assertReleased(run.execute(repo));
  await assertReport(run, repo, id);
  await assertNoRepeat(run);
});

test("repo_steer only reaches its ready lead and cannot reach finished or inactive repos", { timeout: 5000 }, async (t) => {
  const run = await fixture(t);
  const [alpha, beta] = repos;
  assert.equal((await run.steer(alpha, "No lead is running")).isError, true);
  assert.equal(workers.size, 0, "steering an inactive repo must not create a worker");

  const calls = repos.map(run.execute);
  await setImmediate();
  const alphaLead = workers.get(alpha);
  const betaLead = workers.get(beta);
  betaLead.acceptPrompt();
  assert.equal((await run.steer(alpha, "Alpha has not accepted its task")).isError, true);
  assert.deepEqual(betaLead.messages, [], "a ready sibling must not receive the message as a fallback");

  alphaLead.acceptPrompt();
  const message = "Prioritize the compatibility check";
  assert.equal((await run.steer(alpha, message)).isError, false);
  assert.deepEqual(alphaLead.messages, [message]);
  assert.deepEqual(betaLead.messages, []);

  await run.emit("input", { streamingBehavior: "steer" });
  const [alphaId, betaId] = await Promise.all(calls.map(assertReleased));
  await assertReport(run, alpha, alphaId);
  assert.equal((await run.steer(alpha, "Alpha already finished")).isError, true);
  await assertReport(run, beta, betaId);
  await assertNoRepeat(run);
  assert.equal((await run.steer(beta, "The run already ended")).isError, true);
  assert.deepEqual([...workers.keys()], repos);
  assert.equal(workers.get(alpha), alphaLead, "inactive steering must not replace the lead");
  assert.equal(workers.get(beta), betaLead);
  assert.deepEqual(alphaLead.messages, [message], "the finished lead must not be called again");
  assert.deepEqual(betaLead.messages, []);
});

test("a missed report survives restart without redoing work or leaking across repos", { timeout: 5000 }, async (t) => {
  const run = await fixture(t);
  const [repo, other] = repos;
  const call = run.execute(repo);
  await setImmediate();
  const worker = workers.get(repo);
  worker.resolve("Pushed revision abc123");
  const id = await assertReleased(call);
  const original = await nextReport(run);
  assert.match(original.content, /Pushed revision abc123/);
  const retry = await run.execute(repo);
  assert.equal(retry.details.action, "replayed");
  assert.deepEqual(retry.content[0].text, original.content);
  assert.equal(workers.get(repo), worker);

  await run.emit("session_start");
  await run.emit("input");
  await run.emit("before_agent_start");
  assert.equal((await run.steer(other, undefined, id)).isError, true);
  assert.deepEqual((await run.steer(repo, undefined, id)).content[0].text, original.content);
  await run.execute(repo);
  await setImmediate();
  assert.notEqual(workers.get(repo), worker);
  workers.get(repo).resolve("New result");
  assert.match((await nextReport(run)).content, /New result/);
});

test("repo_steer reports an RPC rejection without ending the active worker", { timeout: 5000 }, async (t) => {
  const run = await fixture(t);
  const [repo] = repos;
  const call = run.execute(repo);
  await setImmediate();
  const lead = workers.get(repo);
  lead.acceptPrompt(new Error("Fixture RPC refused the steer"));

  const message = "Check the compatibility issue first";
  const result = await run.steer(repo, message);
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /Fixture RPC refused the steer/);
  assert.deepEqual(lead.messages, [message]);
  await assertReleased(call);
  lead.resolve("Worker finished independently");
  const completed = await nextReport(run);
  assert.equal(completed.details.report.status, "finished");
  assert.match(completed.content, /Worker finished independently/);
  await assertNoRepeat(run);
});

test("pending assignments preserve case and whitespace in literals", async (t) => {
  const run = await fixture(t);
  const [repo] = repos;
  const prompts = ['Find "a b"', 'Find "A b"', 'Find "a  b"'];
  const ids = await Promise.all(prompts.map((prompt) => assertReleased(run.start({ repo, prompt, parallel: true }))));
  for (const [index, prompt] of prompts.entries()) await assertReport(run, prompt, ids[index]);
});

test("independent leads overlap without letting later work bypass an exclusive task", { timeout: 5000 }, async (t) => {
  const run = await fixture(t);
  const [repo] = repos;
  const calls = [
    run.start({ repo, prompt: "Review the frontend", parallel: true }),
    run.start({ repo, prompt: "Review the backend", parallel: true }),
    run.start({ repo, prompt: "Apply the review findings" }),
    run.start({ repo, prompt: "Verify the revised report", parallel: true }),
  ];
  await run.emit("input", { streamingBehavior: "steer" });
  const [frontend, backend, exclusive, later] = await Promise.all(calls.map(assertReleased));
  assert.deepEqual([...workers.keys()], ["Review the frontend", "Review the backend"]);
  const frontendLead = workers.get("Review the frontend");
  const backendLead = workers.get("Review the backend");
  frontendLead.acceptPrompt();
  assert.match((await run.steer(repo, "Priority changed")).content[0].text, /Multiple leads/);
  backendLead.acceptPrompt();
  assert.equal((await run.steer(repo, "Prioritize API compatibility", backend)).isError, false);
  const repeat = await run.start({ repo, prompt: "Review the backend", parallel: true });
  assert.equal(repeat.isError, true);
  assert.match(repeat.content[0].text, new RegExp(`${backend}\\) is already running.*do not start it again`));
  assert.equal(workers.size, 2, "a repeated pending assignment must not start another worker");
  assert.deepEqual(frontendLead.messages, []);
  assert.deepEqual(backendLead.messages, ["Prioritize API compatibility"]);

  await assertReport(run, "Review the frontend", frontend);
  const late = await run.steer(repo, "Finished lead", frontend);
  assert.equal(late.isError, true);
  assert.match(late.content[0].text, /already finished.*do not restart/, "a late steer says the task already reported");
  assert.equal((await run.steer(repo, "One lead remains")).isError, false);
  assert.equal(workers.size, 2, "one active reader must still block the writer");
  await assertReport(run, "Review the backend", backend);
  assert.equal(workers.size, 3, "the writer starts before the later parallel task");
  await assertReport(run, "Apply the review findings", exclusive);
  await assertReport(run, "Verify the revised report", later);
  await assertNoRepeat(run);
});
