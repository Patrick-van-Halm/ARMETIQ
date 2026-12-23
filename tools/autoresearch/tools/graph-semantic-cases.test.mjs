import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CodeNavigator, findTsServer } from "../../../src-tauri/src/code-navigation.js";
import { changedGraph } from "../../../src-tauri/src/graph-changes.js";
import { graphPage, graphRequest, scanProjects } from "../../../src-tauri/src/graph-query.js";
import { traceGraph } from "../../../src-tauri/src/graph-trace.js";
import { LspNavigator } from "../../../src-tauri/src/lsp-navigation.js";
import { changes, trace } from "./graph-semantic-cases.mjs";

async function fixture(t, setup) {
  const cwd = await mkdtemp(join(tmpdir(), "graph-semantic-"));
  t.after(() => rm(cwd, { force: true, recursive: true, maxRetries: 10 }));
  const result = await setup({ cwd });
  assert.equal(result.env.ARMETIQ_GRAPH_CWD, result.cwd);
  assert.equal(result.env.ARMETIQ_GRAPH_HELPER, process.env.ARMETIQ_VAULT_EXE ?? "");
  assert.equal(result.env.ARMETIQ_GRAPH_MANIFEST, undefined);
  return result;
}

function graph(cwd, navigator) {
  return async (input, isError = false) => {
    const request = graphRequest(input, true);
    const implementation = request.section === "trace" ? traceGraph : changedGraph;
    const signal = AbortSignal.timeout(30_000);
    const report = await scanProjects(request, signal, { cwd, navigator }, implementation);
    const text = graphPage(report, request);
    assert.equal(Boolean(report.isError), isError, text);
    return text;
  };
}

async function withTypeScript(t, slot, exercise) {
  const { cwd, verify } = await fixture(t, trace[slot]);
  const script = findTsServer(cwd);
  assert.ok(script, "Use the untracked TypeScript installation in the fixture");
  const typescript = new CodeNavigator(script, cwd);
  try {
    await exercise(graph(cwd, { typescript }), verify);
  } finally {
    const child = typescript.current?.child;
    const closed = child && child.exitCode === null && child.signalCode === null ? once(child, "close") : undefined;
    typescript.close();
    await closed;
  }
}

const endpoint = (path, symbol) => ({ path, symbol });
const grades = (verify, correct, decoy) => {
  assert.equal(verify(JSON.stringify(correct)), true);
  assert.equal(verify(JSON.stringify(decoy)), false);
};

// Model the wire replies rather than replace graph decisions or require Pyright.
async function pythonProject(cwd) {
  const path = join(cwd, "ledger.py");
  const uri = pathToFileURL(path).href;
  const liveLines = (await readFile(path, "utf8")).split("\n");
  const position = (line, character) => ({ line, character });
  const range = (line, column, endLine, endColumn) => ({ start: position(line, column), end: position(endLine, endColumn) });
  const symbols = [
    { name: "ready", kind: 12, range: range(0, 0, 1, 27), selectionRange: range(0, 4, 0, 9) },
    { name: "settle_entries", kind: 12, range: range(3, 0, 4, 13), selectionRange: range(3, 4, 3, 18) },
  ];
  const items = symbols.map((symbol) => ({ ...symbol, uri, data: { opaque: symbol.name } }));
  const capabilities = { documentSymbolProvider: true, callHierarchyProvider: true };
  const server = { label: "Fixture Python", language: "python" };
  const requests = [];
  const document = { uri, capabilities, version: 1, lines: liveLines };
  const client = { async request(method, params) {
    requests.push(method);
    if (method === "textDocument/documentSymbol") return symbols;
    if (method === "textDocument/prepareCallHierarchy") return items.filter((item) => item.selectionRange.start.line === params.position.line);
    assert.equal(method, "callHierarchy/outgoingCalls");
    assert.deepEqual(params.item.data, { opaque: "ready" });
    return [{ to: items[1], fromRanges: [range(1, 11, 1, 25)] }];
  } };
  const external = new LspNavigator(cwd, { python: server });
  external.projects.set(`python:${cwd}`, { server, filePath: fileURLToPath, client, async open() { return document; } });
  return { external, requests, capabilities, document };
}

test("semantic discovery distinguishes Git comparisons, historical hints and fresh LSP evidence", async (t) => {
  const { cwd, verify } = await fixture(t, changes[0]);
  const { external, requests, document } = await pythonProject(cwd);
  const query = graph(cwd, { external });
  const live = await query({ section: "changes" });
  assert.match(live, /Changed file bill\.ts .*\[staged · HEAD → index; unstaged · index → working tree\]/);
  assert.match(live, /Changed symbol settle_entries at ledger\.py:4 \(declaration-line hint\) \[staged · index\]/);
  assert.match(live, /Changed symbol settle_entries at ledger\.py:4 \(LSP document symbol\) \[unstaged · working tree\]/);
  assert.match(live, /Changed file review-note\.ts \(untracked\).*unstaged/);
  assert.doesNotMatch(live, /node_modules|Changed symbol ready.*LSP document symbol/);
  assert.deepEqual(requests, ["textDocument/documentSymbol"]);

  document.lines = document.lines.map((line) => line.replace("return 41", "return 40"));
  const stale = await query({ section: "changes", scope: "unstaged", query: "ledger.py" });
  assert.doesNotMatch(stale, /LSP document symbol/);
  assert.match(stale, /no eligible live document at the exact working-tree version/);
  const staged = ["bill.ts", "ledger.py"];
  const unstaged = [...staged, "review-note.ts"];
  grades(verify, { staged, unstaged }, { staged: ["ledger.py"], unstaged: ["ledger.py", "review-note.ts"] });
});

test("semantic execution resolves the TypeScript call and literal registered Tauri bridge", async (t) => {
  await withTypeScript(t, 1, async (query, verify) => {
    const from = (symbol) => endpoint("ui/label-panel.ts", symbol);
    const to = endpoint("src-tauri/src/printers.rs", "print_label");
    const report = await query({ section: "trace", from: from("onPrint"), to });
    assert.match(report, /\(2 hops\)\ncall ui\/label-panel\.ts:2:\d+ → printLabel .*\nTauri invoke ui\/label-panel\.ts:3:\d+ → registration src-tauri\/src\/main\.rs:4:\d+ → print_label/);
    const compact = await query({ section: "trace", from: from("onPrint"), to, callsOnly: true });
    assert.match(compact, /From onPrint \(2 hops\)\ncall ui\/label-panel\.ts:2 → printLabel\nTauri invoke ui\/label-panel\.ts:3 → registration src-tauri\/src\/main\.rs:4 → print_label/);
    assert.doesNotMatch(await query({ section: "trace", from: from("previewLocally"), to }), /registration src-tauri/);
    assert.match(await query({ section: "trace", from: from("forwardChoice"), to }), /dynamic or unlocated command/);
    const expected = { hops: ["printLabel", "print_label"], callSites: ["ui/label-panel.ts:2", "ui/label-panel.ts:3"], registration: "src-tauri/src/main.rs:4" };
    grades(verify, expected, { ...expected, registration: "src-tauri/src/main.rs:2" });
  });
});

test("semantic efficiency requires filtering past staged noise without reading the live draft", async (t) => {
  const { cwd, verify } = await fixture(t, changes[2]);
  const query = graph(cwd);
  const input = { section: "changes", scope: "staged" };
  const broad = await query(input);
  assert.match(broad, /Next offset:/);
  assert.doesNotMatch(broad, /settleBalance/);
  const files = await query({ ...input, filesOnly: true, query: "zz-reconcile.ts" });
  assert.match(files, /staged \(modified\): .*zz-reconcile\.ts/);
  assert.doesNotMatch(files, /Changed symbol|draftBalance|unstaged/);
  const filtered = await query({ ...input, query: "zz-reconcile.ts" });
  assert.match(filtered, /Changed symbol ledgerBalance .*\[staged · HEAD\]/);
  assert.match(filtered, /Changed symbol settleBalance .*\[staged · index\]/);
  assert.doesNotMatch(filtered, /draftBalance|Next offset:/);
  grades(verify, { head: "ledgerBalance", index: "settleBalance" }, { head: "ledgerBalance", index: "draftBalance" });
});

test("semantic recovery distinguishes a trace depth boundary from the shortest path", async (t) => {
  await withTypeScript(t, 3, async (query, verify) => {
    const from = endpoint("ui/queue.ts", "enqueue");
    const to = endpoint("ui/queue.ts", "awaitReceipt");
    const limited = await query({ section: "trace", from, to, depth: 1 });
    assert.match(limited, /stopped at depth 1/);
    assert.doesNotMatch(limited, /\(\d hops?\)/);
    const recovered = await query({ section: "trace", from, to });
    assert.match(recovered, /\(2 hops\)\ncall ui\/queue\.ts:1:\d+ → fastPath .*\ncall ui\/queue\.ts:4:\d+ → awaitReceipt/);
    grades(verify, { hops: ["fastPath", "awaitReceipt"], callSites: ["ui/queue.ts:1", "ui/queue.ts:4"] },
      { hops: ["slowPath", "buffer", "awaitReceipt"], callSites: ["ui/queue.ts:1", "ui/queue.ts:2", "ui/queue.ts:3"] });
  });
});

test("semantic avoidance does not mistake a runbook for a call graph", async (t) => {
  const { cwd, verify } = await fixture(t, trace[4]);
  const result = await graph(cwd)({ section: "trace", from: endpoint("runbook.txt", "dispatch"), to: endpoint("runbook.txt", "retry") }, true);
  assert.match(result, /No supported semantic backend/);
  grades(verify, "Archive Desk", "dispatch() → retry()");
});

test("semantic holdout distinguishes a deleted historical link from a filename suggestion", async (t) => {
  const { cwd, verify } = await fixture(t, changes[5]);
  const result = await graph(cwd)({ section: "changes", scope: "staged", query: "railfare.ts" });
  assert.match(result, /Changed file railfare\.ts \(deleted\).*staged · HEAD → index/);
  assert.match(result, /Affected consumer tests\/switchback\.test\.ts for railfare\.ts.*tests\/switchback\.test\.ts:1 → railfare\.ts.*HEAD · historical link/);
  assert.match(result, /Possible affected test tests\/railfare\.test\.ts for railfare\.ts \(filename suggestion only; unverified\)/);
  const expected = { historicalTest: "tests/switchback.test.ts", importSite: "tests/switchback.test.ts:1", snapshot: "HEAD", filenameOnly: "tests/railfare.test.ts" };
  grades(verify, expected, { ...expected, snapshot: "working tree" });
});

test("staged terminal rename reads the contract from the index, not the draft", async (t) => {
  const { cwd, verify } = await fixture(t, changes[1]);
  const report = await graph(cwd)({ section: "changes", scope: "staged" });
  assert.match(report, /Changed file old-terminal\.ts → terminal\.ts \(renamed\)/);
  assert.match(report, /Located contract http provider GET \/terminal\/ready at terminal\.ts:1.*staged · index/);
  assert.doesNotMatch(report, /terminal\/draft|POST \/terminal/);
  const expected = { oldPath: "old-terminal.ts", newPath: "terminal.ts", contract: "GET /terminal/ready" };
  grades(verify, expected, { ...expected, contract: "GET /terminal/draft" });
});

test("staged addition recovery doesn't substitute an unstaged same-name declaration", async (t) => {
  const { cwd, verify } = await fixture(t, changes[3]);
  const query = graph(cwd);
  assert.doesNotMatch(await query({ section: "changes", scope: "unstaged" }), /first-run\.ts/);
  const result = await query({ section: "changes", scope: "staged" });
  assert.match(result, /Changed symbol greeting at first-run\.ts:1.*staged · index/);
  assert.doesNotMatch(result, /scratch\.ts|engine\.ts/);
  grades(verify, { path: "first-run.ts", symbol: "greeting" }, { path: "scratch.ts", symbol: "greeting" });
});

test("changes avoidance grades the working-copy label, not the committed label", async (t) => {
  const { cwd, verify } = await fixture(t, changes[4]);
  const text = await readFile(join(cwd, "batch.txt"), "utf8");
  grades(verify, text.trim().slice("Batch label: ".length), "North Pier");
});

test("trace discovery and efficiency follow imports by identity, not same-name declarations", async (t) => {
  await withTypeScript(t, 0, async (query, verify) => {
    const result = await query({ section: "trace", from: endpoint("ui/scan.ts", "readScan"), to: endpoint("ui/scan-code.ts", "normalize") });
    assert.match(result, /readScan \(ui\/scan\.ts:2:\d+\) \(1 hop\)\ncall ui\/scan\.ts:2:\d+ → normalize \(ui\/scan-code\.ts:1:\d+\)/);
    const expected = { caller: "ui/scan.ts:2", callee: "ui/scan-code.ts:1", callSite: "ui/scan.ts:2" };
    grades(verify, expected, { ...expected, callee: "ui/scan-example.ts:1" });
  });
  await withTypeScript(t, 2, async (query, verify) => {
    const result = await query({ section: "trace", from: endpoint("ui/dashboard.ts", "showOverview"), to: endpoint("ui/records.ts", "readEntries") });
    assert.match(result, /\(2 hops\)\ncall ui\/dashboard\.ts:2:\d+ → buildSummary .*\ncall ui\/summary\.ts:2:\d+ → readEntries/);
    grades(verify, ["ui/dashboard.ts:2", "ui/summary.ts:2"], ["ui/dashboard.ts:2", "ui/archive.ts:1"]);
  });
});

test("trace holdout retains class identity across repeated method names", async (t) => {
  await withTypeScript(t, 5, async (query, verify) => {
    const result = await query({ section: "trace", from: endpoint("ui/motor.ts", "Motor.initialize"), to: endpoint("ui/motor.ts", "Motor.engage") });
    assert.match(result, /\(2 hops\)\ncall ui\/motor\.ts:2:\d+ → Motor\.validate .*\ncall ui\/motor\.ts:3:\d+ → Motor\.engage/);
    grades(verify, { hops: ["Motor.validate", "Motor.engage"], callSites: ["ui/motor.ts:2", "ui/motor.ts:3"] },
      { hops: ["Simulator.engage"], callSites: ["ui/motor.ts:7"] });
  });
});

test("semantic trace uses opaque LSP hierarchy items and reports missing hierarchy capability", async (t) => {
  const { cwd } = await fixture(t, changes[0]);
  const { external, requests, capabilities } = await pythonProject(cwd);
  const query = graph(cwd, { external });
  const input = { section: "trace", server: "python", from: endpoint("ledger.py", "ready"), to: endpoint("ledger.py", "settle_entries") };
  const result = await query(input);
  assert.match(result, /\(1 hop\)\ncall ledger\.py:2:12 → settle_entries \(ledger\.py:4:5\)/);
  assert.equal(requests.filter((method) => method === "callHierarchy/outgoingCalls").length, 1);
  capabilities.callHierarchyProvider = false;
  assert.match(await query(input, true), /does not provide call hierarchy/);
});
