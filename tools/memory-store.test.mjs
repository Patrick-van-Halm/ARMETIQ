import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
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
