import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { runCodeAction } from "../src-tauri/src/code-actions.js";
import { languageServerBackend, typescriptBackend } from "../src-tauri/src/code-backends.js";
import { CodeNavigator, SymbolLookupError } from "../src-tauri/src/code-navigation.js";
import { LspNavigator } from "../src-tauri/src/lsp-navigation.js";

const source = "function rate() { return 1; }";
const note = "From the language server's call hierarchy; dynamic dispatch, reflection and string-based calls are not included.";
const expected = ["rate.ts:1-1", source, "", "0 callers (call sites)", "", "0 callees (declarations)", note].join("\n");
const tsStart = { line: 1, offset: 1 };
const tsEnd = { line: 1, offset: source.length + 1 };
const lspStart = { line: 0, character: 0 };

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), "armetiq-code-context-"));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  const file = join(cwd, "rate.ts").replaceAll("\\", "/");
  await writeFile(file, source);
  return { cwd, file };
}

const execute = (backend, action = "context", signal) => runCodeAction({ action, backend, label: () => "rate.ts", signal });

function typescript(cwd, file, onIncoming = () => {}) {
  const navigator = new CodeNavigator(null, cwd);
  const requests = [];
  navigator.current = {
    open() {},
    async request(method) {
      requests.push(method);
      if (method === "navto") return [{ name: "rate", file, start: tsStart, end: tsEnd }];
      if (method === "navtree") return { childItems: [{ text: "rate", spans: [{ start: tsStart, end: tsEnd }] }] };
      if (method === "prepareCallHierarchy") return { file, selectionSpan: { start: tsStart } };
      if (method === "provideCallHierarchyIncomingCalls") await onIncoming();
      return [];
    },
  };
  return { requests, backend: (signal) => typescriptBackend(navigator, { symbol: "rate", path: "rate.ts" }, signal) };
}

function languageServer(cwd, file, onIncoming = () => {}) {
  const navigator = new LspNavigator(cwd, {});
  const requests = [];
  const uri = pathToFileURL(file).href;
  const range = { start: lspStart, end: { line: 0, character: source.length } };
  const item = { name: "rate", kind: 12, uri, range, selectionRange: range };
  let version = 1;
  const project = {
    server: {},
    async open() {
      return { uri, capabilities: { documentSymbolProvider: true, callHierarchyProvider: true }, lines: [source], version };
    },
    client: {
      async request(method) {
        requests.push(method);
        if (method === "textDocument/documentSymbol" || method === "textDocument/prepareCallHierarchy") return [item];
        if (method === "callHierarchy/incomingCalls") onIncoming(() => { version++; });
        return [];
      },
    },
  };
  const external = { run: (input, signal) => navigator.query(project, "typescript", file, cwd, input, signal) };
  return { requests, backend: (signal) => languageServerBackend(external, { symbol: "rate", path: "rate.ts" }, signal) };
}

test("context reuses versioned TypeScript and LSP evidence, not across actions", async (t) => {
  const { cwd, file } = await fixture(t);
  const ts = typescript(cwd, file);
  const lsp = languageServer(cwd, file);
  for (const [name, { backend, requests }, single, body, outgoing] of [
    ["TypeScript", ts, ["navto", "prepareCallHierarchy", "provideCallHierarchyIncomingCalls"], "navtree", "provideCallHierarchyOutgoingCalls"],
    ["LSP", lsp, ["textDocument/documentSymbol", "textDocument/prepareCallHierarchy", "callHierarchy/incomingCalls"], null, "callHierarchy/outgoingCalls"],
  ]) {
    assert.equal(await execute(backend()), expected);
    const [locate, ...callers] = single;
    assert.deepEqual(requests, [locate, ...(body ? [body] : []), ...callers, outgoing]);
    const count = requests.splice(0).length;
    assert.equal(await execute(backend(), "callers"), `0 callers (call sites)\n${note}`);
    assert.deepEqual(requests, single);
    t.diagnostic(`${name}: ${count} context requests; ${requests.length} standalone caller requests`);
  }
});

test("context resolves and prepares again if the document changes between directions", async (t) => {
  const { cwd, file } = await fixture(t);
  const ts = typescript(cwd, file, () => writeFile(file, `${source}\n// changed`));
  const lsp = languageServer(cwd, file, (changeVersion) => changeVersion());
  assert.equal(await execute(ts.backend()), expected);
  assert.deepEqual(ts.requests.slice(-3), ["navto", "prepareCallHierarchy", "provideCallHierarchyOutgoingCalls"]);
  assert.equal(await execute(lsp.backend()), expected);
  assert.deepEqual(lsp.requests.slice(-3), ["textDocument/documentSymbol", "textDocument/prepareCallHierarchy", "callHierarchy/outgoingCalls"]);
});

test("context keeps direction errors local and stops on cancellation", async (t) => {
  const { cwd, file } = await fixture(t);
  const unavailable = typescript(cwd, file, () => { throw new SymbolLookupError("Incoming calls unavailable."); });
  assert.equal(await execute(unavailable.backend()), expected.replace("0 callers (call sites)", "callers (call sites): unavailable. Incoming calls unavailable."));
  assert.equal(unavailable.requests.at(-1), "provideCallHierarchyOutgoingCalls");

  const abort = new AbortController();
  const cancelled = typescript(cwd, file, () => abort.abort());
  await assert.rejects(execute(cancelled.backend(abort.signal), "context", abort.signal), { name: "AbortError" });
  assert.equal(cancelled.requests.at(-1), "provideCallHierarchyIncomingCalls");
});
