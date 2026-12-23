import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

// Pi supplies TypeBox. Exercise the execution boundary even for calls bypassing Pi validation.
const loader = registerHooks({
  resolve(name, context, next) {
    return next(name === "typebox" ? "data:text/javascript,export const Type=new Proxy({},{get:()=>x=>x})" : name, context);
  },
});
const { registerCodeGraph } = await import("../../../src-tauri/src/graph-tool.js").finally(() => loader.deregister());

function graph(t, native, contracts, options) {
  const previous = { ...process.env };
  t.after(() => {
    for (const key of ["ARMETIQ_GRAPH_HELPER", "ARMETIQ_GRAPH_TUNNEL"]) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });
  delete process.env.ARMETIQ_GRAPH_TUNNEL;
  if (native) process.env.ARMETIQ_GRAPH_HELPER = "not-invoked";
  else delete process.env.ARMETIQ_GRAPH_HELPER;
  let tool;
  registerCodeGraph({ registerTool(value) { tool = value; } }, contracts, options);
  return async (input, signal) => {
    const result = await tool.execute("test", input, signal);
    return { error: !!result.isError, text: result.content[0].text };
  };
}

test("contracts-only hosts reject incompatible requests instead of returning unrelated observations", async t => {
  let calls = 0;
  const run = graph(t, false, () => { calls++; return { text: "legacy" }; });
  for (const input of [{ section: "impact", path: "a.js" }, { section: "connections" }, { project: " " }, { offset: -1 }, { cwd: "/" }]) {
    assert.equal((await run(input)).error, true);
  }
  assert.equal(calls, 0);
  assert.match((await run({})).text, /legacy/);
});

test("queries search whole findings and every UTF-8 page retains partial coverage", async t => {
  const findings = Array.from({ length: 60 }, (_, i) => ({ text: `event_${i}: ${"💡".repeat(80)}` }));
  const run = graph(t, true, () => ({ text: "summary", findings, diagnostics: ["Partial: svc failed"] }));
  const input = { section: "contracts" };
  const seen = [];
  for (;;) {
    const { text, error } = await run(input);
    assert.equal(error, false);
    assert.ok(Buffer.byteLength(text) <= 5000);
    assert.match(text, /svc failed/);
    seen.push(...text.matchAll(/event_(\d+):/g).map(m => Number(m[1])));
    const next = Number(/Next offset: (\d+)/.exec(text)?.[1]);
    if (!next) break;
    assert.ok(next > (input.offset ?? 0));
    input.offset = next;
  }
  assert.deepEqual(seen, findings.map((_, i) => i));
  assert.match((await run({ section: "contracts", query: "EVENT_59" })).text, /event_59/);
  assert.match((await run({ section: "contracts", query: "none" })).text, /svc failed/);
});

test("stack graph resolves exact IDs and fails closed before touching ambiguous or remote paths", async t => {
  const member = { target: { kind: "ssh" }, path: process.cwd() };
  const repos = new Map(["1:web", "2:web"].map(id => [id, { member }]));
  const run = graph(t, true, null, { repos: () => repos });
  for (const path of ["../x", "C:foo", "\\\\server\\x", "/etc/passwd", "dir\\..\\x", "\0"]) {
    assert.match((await run({ section: "impact", path, project: "1:web" })).text, /path/i);
  }
  assert.match((await run({ section: "impact", path: "x", project: "web" })).text, /1:web.*2:web/);
  assert.match((await run({ section: "imports", project: "1:web" })).text, /remote/i);
  assert.match((await run({ section: "impact", path: "x", depth: 6 })).text, /depth/i);
  assert.match((await run({ section: "trace", from: { path: "x", symbol: "f" } })).text, /to/i);
});
