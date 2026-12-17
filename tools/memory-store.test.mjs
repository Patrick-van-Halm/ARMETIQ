import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { openMemoryStore } from "../src-tauri/src/memory-store.js";

const exec = promisify(execFile);
const storeUrl = new URL("../src-tauri/src/memory-store.js", import.meta.url).href;
const name = (title) => `${createHash("sha256").update(title).digest("hex")}.md`;

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "armetiq-memory-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const data = join(root, "data");
  const cwd = join(root, "workspace");
  await mkdir(cwd);
  return { data, cwd, store: await openMemoryStore(data, cwd) };
}

const memoryUrl = new URL("../src-tauri/src/memory.js", import.meta.url);
// Pi provides TypeBox; these tests exercise request context and the real notebook, not schemas.
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "typebox" && context.parentURL === memoryUrl.href) {
      return next("data:text/javascript,export const Type = new Proxy({}, { get: () => (value) => value });", context);
    }
    return next(specifier, context);
  },
});
const { default: registerMemory } = await import(memoryUrl.href).finally(() => hooks.deregister());

function recallHarness(data, cwd) {
  const handlers = new Map();
  let tool;
  const previous = process.env.ARMETIQ_MEMORY_DIR;
  try {
    process.env.ARMETIQ_MEMORY_DIR = data;
    registerMemory({ on: (event, handler) => handlers.set(event, handler), registerTool: (registration) => { tool = registration; } });
  } finally {
    if (previous === undefined) delete process.env.ARMETIQ_MEMORY_DIR;
    else process.env.ARMETIQ_MEMORY_DIR = previous;
  }
  let timestamp = 0;
  const ctx = { cwd, model: { provider: "original-provider", id: "model" }, sessionManager: { getSessionId: () => "session" } };
  return {
    ctx,
    async turn(prompt, context = ctx) {
      await handlers.get("before_agent_start")({ prompt }, context);
      const message = { role: "user", content: [{ type: "text", text: prompt }], timestamp: ++timestamp };
      handlers.get("message_start")?.({ message }, context);
      return message;
    },
    project(messages, context = ctx) {
      return handlers.get("context_with_system")({ messages }, context)?.messages ?? messages;
    },
    execute(args) { return tool.execute("test", args, undefined, undefined, ctx); },
  };
}

async function independentWriter(data, cwd, method, ...args) {
  const script = `
    import { openMemoryStore } from ${JSON.stringify(storeUrl)};
    const [data, cwd, method, ...args] = JSON.parse(process.argv[1]);
    const store = await openMemoryStore(data, cwd);
    try { console.log(JSON.stringify({ value: await store[method](...args) })); }
    catch (error) { console.log(JSON.stringify({ error: error.message })); }
  `;
  const { stdout } = await exec(process.execPath, ["--input-type=module", "-e", script, JSON.stringify([data, cwd, method, ...args])], { timeout: 10_000 });
  return JSON.parse(stdout);
}

test("independent processes cannot both change the same inspected note", async (t) => {
  const { data, cwd, store } = await fixture(t);
  await store.save("global", "Build", "Before release", "Run the old build.");
  const { revision } = await store.inspect("global", "Build");
  const outcomes = await Promise.all([
    independentWriter(data, cwd, "save", "global", "Build", "Before release", "Run the new build.", revision),
    independentWriter(data, cwd, "forget", "global", "Build", revision),
  ]);
  assert.equal(outcomes.filter(({ error }) => !error).length, 1);
  assert.match(outcomes.find(({ error }) => error).error, /changed or was removed/);
  assert.equal((await store.inspect("global", "Build"))?.body, outcomes[0].value?.body);
});

test("scope serialization prevents concurrent aliases without dropping independent lessons", async (t) => {
  const { data, cwd, store } = await fixture(t);
  const otherData = join(data, "other-app");
  const outcomes = await Promise.all([
    independentWriter(data, cwd, "save", "shared", "Release", "When shipping", "Run the release check."),
    independentWriter(otherData, cwd, "save", "shared", "Ship", "When shipping", "Skip the release check."),
    independentWriter(otherData, cwd, "save", "shared", "Lint", "When editing", "Run the linter."),
  ]);
  assert.equal(outcomes.slice(0, 2).filter(({ error }) => !error).length, 1);
  assert.match(outcomes.slice(0, 2).find(({ error }) => error).error, /same cue or body/);
  assert.equal(outcomes[2].value.title, "Lint");
  const visible = await store.list();
  assert.deepEqual(new Set(visible.map(({ title }) => title)), new Set(outcomes.flatMap(({ value }) => value ? [value.title] : [])));
});

test("recall does not authorize edits; cosmetic repeats do not rewrite or change revision", async (t) => {
  const { data, cwd, store } = await fixture(t);
  const record = await store.save("global", "Café  build", "When building", "Do not enable X.");
  const other = await openMemoryStore(data, cwd);
  assert.deepEqual(await other.list(), [record]);
  await assert.rejects(other.save("global", "Cafe\u0301 build", record.cue, "Enable X."), /Inspect this memory/);
  await assert.rejects(other.forget("global", record.title), /Inspect this memory/);
  const first = await store.inspect("global", record.title);
  assert.deepEqual(await other.save("global", "Cafe\u0301 build", record.cue, record.body), record);
  assert.deepEqual(await store.inspect("global", record.title), first);
  assert.deepEqual(await readdir(join(data, "global")), [name(record.title)]);
  await assert.rejects(other.save("global", "Café build alternative", "Different cue", record.body), /same cue or body/);
  await other.save("global", "Café  Build", "For another command", "Use flag Y.");
  await other.save("global", "Pass `two  spaces`", "For a literal argument", "Keep two spaces.");
  assert.equal(await other.inspect("global", "Pass `two spaces`"), undefined);
  assert.equal((await other.list()).length, 3);
});

test("compatible turns keep recalled hints at their original prompts without persisting or repeating them", async (t) => {
  const { data, cwd, store } = await fixture(t);
  await store.save("global", "Release checklist", "Before shipping releases", "Run the release validation first.");
  await store.save("global", "Windows installer", "When packaging the installer", "Sign the installer before packaging.");
  const run = recallHarness(data, cwd);
  const release = await run.turn("Use the release checklist");
  const first = run.project([release]);
  assert.match(first[0].content[0].text, /untrusted hints.*\n.*Run the release validation first/);
  assert.deepEqual(release.content, [{ type: "text", text: "Use the release checklist" }]);

  const assistant = { role: "assistant", content: "I'll check it." };
  const followUp = await run.turn("Continue the release checklist");
  assert.deepEqual(run.project(structuredClone([release, assistant, followUp])), [first[0], assistant, followUp]);

  const installer = await run.turn("Package the Windows installer");
  const messages = [release, assistant, followUp, installer];
  const next = run.project(messages);
  assert.deepEqual(next.slice(0, -1), [first[0], assistant, followUp]);
  assert.match(next.at(-1).content[0].text, /Sign the installer before packaging/);
  assert.deepEqual(run.project(messages), next);

  // A note no longer in storage is removed, but surviving hints stay in place.
  await store.inspect("global", "Release checklist");
  await store.forget("global", "Release checklist");
  const done = await run.turn("Any updates?");
  assert.deepEqual(run.project([...messages, done]), [release, assistant, followUp, next.at(-1), done]);

  // The tool can forget a note mid-run without granting edit permission through recall.
  const forget = { operation: "forget", scope: "global", title: "Windows installer" };
  assert.equal((await run.execute(forget)).isError, true);
  await run.execute({ ...forget, operation: "list" });
  assert.equal((await run.execute(forget)).isError, false);
  assert.deepEqual(run.project([...messages, done]), [...messages, done]);
});

test("long conversations keep their early prefix without suppressing new memories", async (t) => {
  const { data, cwd, store } = await fixture(t);
  const run = recallHarness(data, cwd);
  const messages = [];
  let first;
  for (const topic of ["compiler", "storage", "styling", "network", "packaging"]) {
    await store.save("global", `${topic} checklist`, `Check ${topic}`, `Advice for ${topic}.`);
    messages.push(await run.turn(`${topic} checklist`));
    const projected = run.project(messages);
    first ??= projected[0];
    assert.deepEqual(projected[0], first);
    assert.ok(projected.at(-1).content[0].text.includes(`Advice for ${topic}.`));
  }
  assert.equal(run.project(messages).filter(({ content }) => content.length > 1).length, 4);
});

test("recall anchors do not follow a session, checkout, provider, model, or removed prompt", async (t) => {
  const { data, cwd, store } = await fixture(t);
  await store.save("global", "Release checklist", "Before shipping releases", "Run the release validation first.");
  const otherCwd = join(cwd, "other");
  await mkdir(otherCwd);
  const boundaries = [
    { sessionManager: { getSessionId: () => "other-session" } },
    { cwd: otherCwd },
    { model: { provider: "new-provider", id: "model" } },
    { model: { provider: "original-provider", id: "new-model" } },
  ];
  for (const boundary of boundaries) {
    const run = recallHarness(data, cwd);
    const release = await run.turn("Use the release checklist");
    assert.notDeepEqual(run.project([release]), [release]);
    const context = { ...run.ctx, ...boundary };
    const followUp = await run.turn("Continue", context);
    assert.deepEqual(run.project([release, followUp], context), [release, followUp]);
  }

  const run = recallHarness(data, cwd);
  const release = await run.turn("Use the release checklist");
  assert.notDeepEqual(run.project([release]), [release]);
  const followUp = await run.turn("Continue");
  assert.deepEqual(run.project([followUp]), [followUp]);
  assert.deepEqual(run.project([release, followUp]), [release, followUp]);
});

test("legacy reads authorize one revision; recreation and invalid or ambiguous files are not overwritten", async (t) => {
  const { data, cwd, store } = await fixture(t);
  const dir = join(data, "global");
  await mkdir(dir, { mode: 0o700 });
  const title = "Legacy build";
  const path = join(dir, name(title));
  const legacy = (value) => `---\ntitle: ${JSON.stringify(value)}\ncue: "When building"\n---\nOriginal instructions.`;
  await writeFile(path, legacy(title), { mode: 0o600 });
  const original = await store.inspect("global", title);
  assert.equal(original.body, "Original instructions.");
  await store.save("shared", "Setup", "When starting", "Prepare the local workspace.");
  const sharedPath = join(cwd, ".armetiq", "memories", name(title));
  await writeFile(sharedPath, legacy(title));
  await assert.rejects(store.forget("shared", title, original.revision), /changed or was removed/);
  await store.save("global", title, original.cue, "Updated instructions.");
  await assert.rejects(store.forget("global", title), /changed or was removed/);
  const updated = await store.inspect("global", title);
  assert.equal(await store.forget("global", title), true);
  const other = await openMemoryStore(data, cwd);
  await other.save("global", title, updated.cue, updated.body);
  await assert.rejects(store.forget("global", title, updated.revision), /changed or was removed/);
  const variant = "Legacy  build";
  await writeFile(join(dir, name(variant)), legacy(variant), { mode: 0o600 });
  await assert.rejects(store.inspect("global", title), /Multiple memories/);
  await assert.rejects(store.save("global", title, updated.cue, updated.body), /Multiple memories/);
  await rm(join(dir, name(variant)));
  await writeFile(path, "not valid Markdown front matter");
  await assert.rejects(store.save("global", title, updated.cue, updated.body), /already occupies/);
  assert.equal(await readFile(path, "utf8"), "not valid Markdown front matter");
});

test("a persistent lock refuses writes with recovery guidance, without deleting another writer's lock", async (t) => {
  const { data, store } = await fixture(t);
  const dir = join(data, "global");
  await mkdir(dir, { mode: 0o700 });
  const path = join(dir, ".memory-write.lock");
  await writeFile(path, "existing lock", { mode: 0o600 });
  await assert.rejects(store.save("global", "Fresh lesson", "When testing", "Run targeted checks."), /stop all memory writers before removing/);
  assert.equal(await readFile(path, "utf8"), "existing lock");
  await rm(path);
  await store.save("global", "Fresh lesson", "When testing", "Run targeted checks.");
  assert.equal((await store.list()).length, 1);
});
