import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setWorkspacePathGuard } from "./code-navigation.js";
import { snapshotFiles, snapshotTexts } from "./graph-changes-git.js";
import { changedGraph } from "./graph-changes.js";

async function checkout(t) {
  const cwd = await mkdtemp(join(tmpdir(), "armetiq-changes-"));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
  git("init", "-q");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("config", "core.autocrlf", "false");
  return {
    cwd, git, put: (path, text) => writeFile(join(cwd, path), text),
    graph: (scope) => changedGraph(cwd, { project: "fixture", scope, depth: 2 }),
  };
}

const rendered = ({ findings }) => findings.map(({ text }) => text).join("\n");

test("paired Git scopes retain staged undo, renamed contracts and deleted test consumers without writing the index", async (t) => {
  const { cwd, git, put, graph } = await checkout(t);
  const original = "export function price() {\n  return 1;\n}\n";
  await mkdir(join(cwd, "tests"));
  await Promise.all([
    put(".gitignore", "ignored.ts\n"),
    put(".gitattributes", "price.ts diff=external filter=inactive\n"),
    put("price.ts", original),
    put("provider.ts", "app.get('/ready', handler);\n"),
    put("legacy.ts", "export const status = 200;\n"),
    put("tests/smoke.test.ts", "import { status } from '../legacy.js';\n"),
    put("tests/price.test.ts", "// Similar filename only; does not import price.\n"),
  ]);
  git("add", ".");
  git("commit", "-qm", "base");
  await put("price.ts", original.replace("return 1", "return 2"));
  git("add", "price.ts");
  git("mv", "provider.ts", "renamed provider.ts");
  git("rm", "-q", "legacy.ts");
  await Promise.all([put("price.ts", original), put("candidate.ts", "export const introduced = 3;\n"), put("ignored.ts", "export const hidden = 1;\n")]);
  git("config", "diff.external", "false");
  git("config", "filter.inactive.clean", "false");
  git("config", "filter.inactive.required", "true");
  const statusArgs = ["-c", "filter.inactive.required=false", "-c", "filter.inactive.clean=", "--no-optional-locks", "status", "--porcelain=v1"];
  const status = git(...statusArgs);
  const index = await readFile(join(cwd, ".git", "index"));
  const results = await Promise.all([graph("both"), graph("staged"), graph("unstaged")]);
  for (const result of results) assert.equal(result.isError, undefined, result.diagnostics.join("\n"));
  const [both, staged, unstaged] = results.map(rendered);
  assert.match(both, /Changed file price\.ts.*staged · HEAD → index.*unstaged · index → working tree/);
  assert.match(staged, /Changed symbol price at price\.ts:1.*staged · index/);
  assert.match(unstaged, /Changed symbol price at price\.ts:1.*unstaged · working tree/);
  assert.match(staged, /Changed file provider\.ts → renamed provider\.ts/);
  assert.match(staged, /Located contract http provider GET \/ready at renamed provider\.ts:1.*index/);
  assert.match(staged, /Affected consumer tests\/smoke\.test\.ts for legacy\.ts.*tests\/smoke\.test\.ts:1 → legacy\.ts.*HEAD · historical link/);
  assert.match(staged, /Affected test tests\/smoke\.test\.ts \(resolved imports\).*HEAD · historical link/);
  assert.match(both, /Possible affected test tests\/price\.test\.ts.*filename suggestion only/);
  assert.match(unstaged, /Changed file candidate\.ts \(untracked\)/);
  assert.doesNotMatch(both, /ignored\.ts|return [12]/);
  assert.doesNotMatch(staged, /candidate\.ts/);
  assert.doesNotMatch(unstaged, /legacy\.ts|renamed provider\.ts/);
  assert.deepEqual(await readFile(join(cwd, ".git", "index")), index);
  assert.equal(git(...statusArgs), status);
});

test("unborn staging, clean comparisons and unavailable HEAD are distinct", async (t) => {
  const { cwd, git, put, graph } = await checkout(t);
  await put("start.ts", "export const ready = true;\n");
  git("add", "start.ts");
  const unborn = await graph("staged");
  assert.equal(unborn.isError, undefined, unborn.diagnostics.join("\n"));
  assert.match(rendered(unborn), /Changed file start\.ts \(added\)/);
  git("commit", "-qm", "first commit");
  const clean = await graph("both");
  assert.equal(clean.isError, undefined);
  assert.deepEqual(clean.findings, []);
  assert.doesNotMatch(clean.diagnostics.join("\n"), /unavailable|partial/);
  await writeFile(join(cwd, ".git", "HEAD"), `${"1".repeat(40)}\n`);
  await put("working.ts", "export const working = true;\n");
  const missing = await graph("staged");
  assert.equal(missing.isError, true);
  assert.match(missing.diagnostics.join("\n"), /HEAD snapshot is unavailable/);
  const partial = await graph("both");
  assert.equal(partial.isError, undefined);
  assert.match(partial.diagnostics.join("\n"), /HEAD snapshot is unavailable/);
  assert.match(rendered(partial), /Changed file working\.ts \(untracked\)/);
});

test("nested checkout paths are rejected during enumeration and before Git blob reads", async (t) => {
  const { cwd } = await checkout(t);
  const nested = join(cwd, "nested", "provider.ts");
  const oid = "a".repeat(40);
  setWorkspacePathGuard((path) => path === nested ? "Belongs to a nested checkout" : undefined);
  t.after(() => setWorkspacePathGuard(undefined, undefined));
  const listing = await snapshotFiles(cwd, async () => Buffer.from(`100644 blob ${oid}\tnested/provider.ts\0`), "HEAD", "head");
  assert.equal(listing.files.size, 0);
  const texts = await snapshotTexts(cwd, () => assert.fail("Must not invoke Git on a denied blob"), new Map([["nested/provider.ts", oid]]), ["nested/provider.ts"]);
  assert.equal(texts.size, 0);
});

test("launching-shell Git overrides cannot redirect a changes query to another checkout", async (t) => {
  const selected = await checkout(t);
  const other = await checkout(t);
  await selected.put("selected.ts", "export const selected = true;\n");
  await other.put("outside.ts", "export const outside = true;\n");
  selected.git("add", "selected.ts");
  other.git("add", "outside.ts");
  const moduleUrl = new URL("./graph-changes.js", import.meta.url).href;
  const script = `import { changedGraph } from ${JSON.stringify(moduleUrl)};
    console.log(JSON.stringify(await changedGraph(process.cwd(), { project: 'fixture', scope: 'staged' })));`;
  const result = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "--eval", script], {
    cwd: selected.cwd, encoding: "utf8", windowsHide: true,
    env: { ...process.env, GIT_DIR: join(other.cwd, ".git"), GIT_WORK_TREE: other.cwd, GIT_INDEX_FILE: join(other.cwd, ".git", "index") },
  }));
  assert.equal(result.isError, undefined, result.diagnostics.join("\n"));
  assert.match(rendered(result), /Changed file selected\.ts/);
  assert.doesNotMatch(rendered(result), /outside\.ts/);
});

test("document symbols apply only to an exact live version; historical languages use labeled snapshot hints", async (t) => {
  const { cwd, git, put } = await checkout(t);
  await put("calc.py", "def base():\n    return 1\n");
  await put("mathematics.lean", "import Mathlib\n");
  await put("service.go", "package worker\nfunc initial() {}\n");
  await put("main.rs", "pub fn initial() {}\n");
  git("add", ".");
  git("commit", "-qm", "base");
  const indexed = "def indexed():\n    return 1\n";
  const live = indexed.replace("return 1", "return 2");
  await put("calc.py", indexed);
  await put("service.go", "package worker\nfunc (worker *Worker) refresh() {}\n");
  await put("main.rs", "pub(crate) async fn refresh() {}\n");
  git("add", ".");
  await put("calc.py", live);

  const requests = [];
  let stale = false;
  const external = { run: async (input, signal) => {
    assert.equal(signal.aborted, false);
    requests.push(input);
    const start = { line: 0, character: 0 };
    return {
      rows: [{ name: "semanticArea", names: ["Module", "semanticArea"], position: start, range: { start, end: { line: 2, character: 0 } } },
        { name: "outsideEdit", names: ["outsideEdit"], position: start, range: { start, end: { line: 1, character: 0 } } }],
      lines: (stale ? indexed : live).split("\n"),
    };
  } };
  const result = await changedGraph(cwd, { project: "fixture" }, undefined, { external });
  assert.equal(result.diagnostics.filter((message) => message.includes("Static import fallback unavailable for: lean4")).length, 1);
  assert.equal(result.diagnostics.filter((message) => message.includes("Static import fallback reports unresolved package/compiler imports only for: go")).length, 1);
  const output = rendered(result);
  assert.deepEqual(requests, [{ action: "graphSymbols", path: "calc.py" }]);
  assert.match(output, /Changed symbol Module\.semanticArea at calc\.py:1 \(LSP document symbol\) \[unstaged · working tree\]/);
  assert.doesNotMatch(output, /outsideEdit/);
  assert.match(output, /Changed symbol indexed at calc\.py:1 \(declaration-line hint\).*staged · index/);
  assert.match(output, /Changed symbol refresh at service\.go:2 \(declaration-line hint\).*staged · index/);
  assert.match(output, /Changed symbol refresh at main\.rs:1 \(declaration-line hint\).*staged · index/);
  assert.match(output, /Changed file calc\.py.*partial symbol coverage/);
  stale = true;
  const staleOutput = rendered(await changedGraph(cwd, { project: "fixture", scope: "unstaged" }, undefined, { external }));
  assert.equal(requests.length, 2);
  assert.doesNotMatch(staleOutput, /semanticArea/);
  assert.match(staleOutput, /no eligible live document at the exact working-tree version/);
});
