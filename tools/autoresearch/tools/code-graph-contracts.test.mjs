import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { graphPage } from "../../../src-tauri/src/graph-query.js";
import { grepContracts, localContracts } from "../../../src-tauri/src/local-contracts.js";
import { classifyContracts, contractReport, contractScan, parseContractSource, selectContractProject } from "../../../src-tauri/src/stack-contracts.js";

async function folder(t) {
  const cwd = await mkdtemp(join(tmpdir(), "armetiq-contracts-"));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  return cwd;
}

test("routes are classified per call, with all equal-best locations and no string/test evidence", async (t) => {
  const cwd = await folder(t);
  const repo = `1:${basename(cwd)}`;
  const client = [
    'fetch("/a"); fetch("/b", {method: "POST"});',
    'const fixture = `fetch("/fixture")`;',
    '// fetch("/comment");',
    '/*',
    'fetch("/block-comment");',
    '*/ fetch(`/base/${key}`); fetch(`${BASE}/dynamic`);',
    'fetch("https://user:credential-sentinel@external.example/a?token=REDACTED");',
    'fetch(variable); fetch("/unknown-method", { method });',
    'fetch("/a"); fetch("/a");',
  ];
  const routes = [
    'app.get("/a", one); app.get("/a", two);',
    'app.get("/b", read); app.get("/:id", param); app.all("/a", wildcard);',
    'router.get("/different/path", suffix);',
  ];
  const rust = [
    'let v = http.Get("/prod-before");',
    '#[cfg(test)]',
    'mod tests {',
    '    let v = http.Get("/test-only");',
    '}',
    'let v = http.Get("/prod-after");',
    'let v = r#"http.Get("/raw-string")"#;',
  ];
  await Promise.all([["client.js", client], ["routes.js", routes], ["inline.rs", rust]].map(([file, lines]) => writeFile(join(cwd, file), `${lines.join("\n")}\n`)));
  const { text } = await grepContracts(cwd);
  const stack = contractScan(repo, text);
  const local = await localContracts(cwd, undefined, repo);
  assert.equal(local.isError, false);
  assert.deepEqual(local.findings, contractReport([stack]).findings);
  const findings = classifyContracts([stack]);
  assert.deepEqual(classifyContracts([{ ...stack, rows: stack.rows.toReversed() }]), findings);
  const calls = findings.filter((row) => row.role === "consumer");
  assert.equal(calls.filter((row) => row.source === "GET /a").length, 4); // Three relative calls and one external call.
  const ambiguous = calls.filter((row) => row.source === "GET /a" && row.state === "ambiguous");
  assert.equal(ambiguous.length, 3);
  assert.deepEqual(ambiguous[0].partners.map((row) => [row.file, row.line, row.column]), [["routes.js", 1, 1], ["routes.js", 1, 21]]);
  assert.match(calls.find((row) => row.source === "POST /b").reason, /method mismatch/);
  assert.match(calls.find((row) => row.source === "GET /dynamic").reason, /dynamic base URL/i);
  assert.match(calls.find((row) => row.source === "UNKNOWN /unknown-method").reason, /method not established/);
  assert.match(local.text, /external\.example/);
  assert.match(local.text, /\/prod-before[\s\S]*\/prod-after|\/prod-after[\s\S]*\/prod-before/);
  assert.doesNotMatch(local.text, /fixture|comment|test-only|raw-string|credential-sentinel|query-sentinel/);
  assert.deepEqual(parseContractSource(repo, "client.js", 'fetch(\n  "/multiline",\n  {method: "POST"}\n);').map((row) => [row.method, row.path]), [["POST", "/multiline"]]);
});

test("the callback keeps late Unicode observations and qualifies scan failures without exposing source values", () => {
  const rows = Array.from({ length: 16 }, (_, i) => `bus.publish("event_${i + 1}");`);
  const unicode = Array.from({ length: 90 }, (_, i) => `events/${String(i).padStart(3, "0")}/${"概要".repeat(16)}`);
  const topics = [...rows.map((row, i) => `topics.js:${i + 1}:${row}`), ...unicode.map((name, i) => `topics-${i}.js:1:bus.publish("${name}");`)];
  const scan = contractScan("1:producer", [...topics, '.env:1:PRIVATE_KEY=env-sentinel', 'client.js:1:fetch("/missing");'].join("\n"));
  const unavailable = { repo: "2:consumer", error: "raw source sentinel" };
  const partial = contractReport([scan, unavailable]);
  assert.equal(partial.isError, false);
  const event = graphPage(partial, { section: "contracts", query: "EVENT_16" });
  assert.match(event, /TOPIC provider event_16/);
  assert.doesNotMatch(event, /event_15|sentinel/);
  const seen = [];
  let offset = 0;
  do {
    const page = graphPage(partial, { section: "contracts", query: "events/", offset });
    assert.ok(Buffer.byteLength(page) <= 5000);
    assert.match(page, /2:consumer unavailable/);
    seen.push(...[...page.matchAll(/TOPIC provider (\S+) \(/g)].map((hit) => hit[1]));
    const next = Number(/Next offset: (\d+)/.exec(page)?.[1] ?? 0);
    assert.ok(next === 0 || next > offset);
    offset = next;
  } while (offset);
  assert.deepEqual(seen, unicode);
  const empty = graphPage(partial, { section: "contracts", query: "env-sentinel" });
  assert.match(empty, /No matching observations/);
  assert.match(empty, /2:consumer unavailable/);
  assert.ok(partial.diagnostics.some((text) => text.includes("2:consumer unavailable")));
  assert.match(partial.text, /No matching route; unconfirmed under incomplete scan coverage/);
  assert.doesNotMatch(partial.text, /sentinel/);
  assert.equal(contractReport([unavailable]).isError, true);
  const restored = contractReport([scan, contractScan("2:consumer", 'subscriber.js:1:bus.subscribe("event_16");')]);
  assert.match(restored.findings.find(({ text }) => text.includes("event_16")).text, /2:consumer.*1:producer/);
  assert.doesNotMatch(restored.text, /incomplete scan/);
});

test("project selection rejects duplicate labels, accepts numbered IDs, and honours abort", async (t) => {
  assert.match(selectContractProject("api", ["1:api", "2:api"]).error, /1:api, 2:api/);
  assert.deepEqual(selectContractProject("2:api", ["1:api", "2:api"]).ids, ["2:api"]);
  assert.match(selectContractProject("2:API", ["1:api", "2:api"]).error, /No repository matches/);
  const cwd = await folder(t);
  const unknown = await localContracts(cwd, undefined, "unknown");
  assert.equal(unknown.isError, true);
  assert.ok(unknown.text.includes(`1:${basename(cwd)}`));
  assert.equal((await localContracts(cwd, AbortSignal.abort())).text, "Contract scan cancelled.");
});
