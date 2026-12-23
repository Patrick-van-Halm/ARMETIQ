import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { traceGraph } from "./graph-trace.js";
import { LspNavigator } from "./lsp-navigation.js";

async function hierarchy(t, id = "python") {
  const root = await realpath(await mkdtemp(join(tmpdir(), "graph-lsp-")));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  execFileSync("git", ["init", "-q"], { cwd: root });
  const server = { label: "Test server", language: "python" };
  const external = new LspNavigator(root, { [id]: server });
  const names = ["start", "middle", "goal"];
  const range = { start: { line: 0, character: 4 }, end: { line: 0, character: 9 } };
  const items = names.map((name, i) => ({ name, kind: 12, uri: pathToFileURL(join(root, `${name}.py`)).href, range, selectionRange: range, data: { id: i } }));
  for (const name of names) await writeFile(join(root, `${name}.py`), `def ${name}(): pass\n`);
  const capabilities = { documentSymbolProvider: true, callHierarchyProvider: true };
  const calls = [];
  const project = {
    server, filePath: fileURLToPath,
    async open(file) { return { uri: pathToFileURL(file).href, capabilities, version: 1, lines: [`def ${basename(file, ".py")}(): pass`, ""] }; },
    client: { async request(method, { item, textDocument }) {
      if (textDocument) return items.filter(entry => entry.uri === textDocument.uri);
      assert.equal(method, "callHierarchy/outgoingCalls");
      calls.push(item.name);
      return [{ to: items[item.data.id + 1], fromRanges: [range] }];
    } },
  };
  external.projects.set(`${id}:${root}`, project);
  const input = { from: { path: "start.py", symbol: "start" }, to: { path: "goal.py", symbol: "goal" } };
  return { capabilities, project, calls, external, input, trace: (approve) => traceGraph(root, input, undefined, { external, approve }) };
}

test("trace uses the selected LSP's opaque hierarchy items, file locations and depth budget", async t => {
  const { calls, trace, input, external } = await hierarchy(t, "python_jedi");
  input.server = "python_jedi";
  const report = await trace();
  assert.match(report.findings[0]?.text ?? "", /2 hops.*call start.py:1:5 → middle.*call middle.py:1:5 → goal/s, report.diagnostics.join("\n"));
  assert.deepEqual(calls, ["start", "middle"]);
  input.depth = 1;
  assert.match((await trace()).diagnostics.join(" "), /stopped at depth 1/);
  input.server = "rust";
  assert.match((await trace()).diagnostics.join(" "), /does not handle/);
  const symbols = await external.run({ action: "graphSymbols", path: "start.py" });
  assert.equal(symbols.rows[0].name, "start");
});

test("trace distinguishes unavailable hierarchy, refused trust and out-of-scope targets from a verified miss", async t => {
  const { project, capabilities, calls, trace } = await hierarchy(t);
  capabilities.callHierarchyProvider = false;
  const unsupported = await trace();
  assert.equal(unsupported.isError, true);
  assert.match(unsupported.diagnostics.join(" "), /call hierarchy/);
  capabilities.callHierarchyProvider = true;
  const request = project.client.request;
  project.client.request = (method, params) => params.item ? [{ to: { uri: "file:///outside.py", name: "goal" }, fromRanges: [{}] }] : request(method, params);
  const outside = await trace();
  assert.deepEqual(outside.findings, []);
  assert.match(outside.diagnostics.join(" "), /outside|excluded|unresolved/i);
  project.server.trustReason = "project setup";
  const refused = await trace(async () => false);
  assert.match(refused.diagnostics.join(" "), /not approved/);
  assert.deepEqual(calls, []);
});
