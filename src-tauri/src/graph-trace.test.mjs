import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { CodeNavigator } from "./code-navigation.js";
import { traceGraph } from "./graph-trace.js";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "armetiq-trace-"));
  const script = createRequire(import.meta.url).resolve("typescript/lib/tsserver.js");
  const nav = new CodeNavigator(script, root);
  t.after(async () => {
    const child = nav.current?.child;
    const closed = child && child.exitCode === null && child.signalCode === null ? once(child, "close") : undefined;
    nav.close();
    await closed;
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  execFileSync("git", ["init", "--quiet"], { cwd: root });
  const write = (path, text) => {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  write("tsconfig.json", '{"compilerOptions":{"module":"commonjs"},"include":["*.ts"]}');
  return { root, write, trace: (from, to, depth, navigator = nav) => traceGraph(root, { project: "test", from, to, depth }, undefined, navigator) };
}

const endpoint = (symbol, path = "calls.ts") => ({ path, symbol });

test("trace proves the literal invoke and registration, rejecting dynamic and commented-out registrations", async (t) => {
  const { root, write, trace } = fixture(t);
  write("node_modules/@tauri-apps/api/core.d.ts", "export declare function invoke(name: string): Promise<void>;");
  write("calls.ts", `import { invoke as send } from "@tauri-apps/api/core";
export function literal() { return send("read_items"); }
export function dynamic(name: string) { return send(name); }
export function shadow() { const send = (_name: string) => {}; return send("read_items"); }`);
  write("src-tauri/Cargo.toml", '[package]\nname = "fixture"\n');
  write("src-tauri/src/commands.rs", "#[tauri::command]\npub(crate) async fn read_items() {}\n");
  const registered = "mod commands;\nfn main() { tauri::Builder::default().invoke_handler(tauri::generate_handler![commands::read_items]); }";
  write("src-tauri/src/main.rs", registered);
  const goal = endpoint("read_items", "src-tauri/src/commands.rs");
  const priorGitDir = process.env.GIT_DIR;
  let verified;
  try {
    process.env.GIT_DIR = join(root, "wrong-git-dir");
    verified = await trace(endpoint("literal"), goal);
  } finally {
    if (priorGitDir === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = priorGitDir;
  }
  assert.match(verified.findings[0]?.text ?? "", /\(1 hop\)\nTauri invoke calls\.ts:2:\d+ → registration src-tauri\/src\/main\.rs:2:\d+ → read_items \(src-tauri\/src\/commands\.rs:2:\d+\)/);
  const dynamic = await trace(endpoint("dynamic"), goal);
  assert.deepEqual(dynamic.findings, []);
  assert.match(dynamic.diagnostics.join("\n"), /dynamic or unlocated command/);
  assert.deepEqual((await trace(endpoint("shadow"), goal)).findings, []);

  write("src-tauri/src/main.rs", `/* ${registered} */\nconst FIXTURE: &str = r#"${registered}"#;`);
  const missing = await trace(endpoint("literal"), goal);
  assert.deepEqual(missing.findings, []);
  assert.match(missing.diagnostics.join("\n"), /no unique verified registration/);
});

test("trace breaks shortest-path ties by location, stops at depth, and reports identity errors", async (t) => {
  const { write, trace } = fixture(t);
  write("calls.ts", `export function start() { later(); earlier(); }
function earlier() { goal(); }
function later() { start(); goal(); }
function goal() {}
class One { same() {} }
class Two { same() {} }`);
  const shortest = await trace(endpoint("start"), endpoint("goal"));
  assert.match(shortest.findings[0]?.text ?? "", /\(2 hops\)\ncall calls\.ts:1:\d+ → earlier \(calls\.ts:2:\d+\)\ncall calls\.ts:2:\d+ → goal \(calls\.ts:4:\d+\)/);
  const shallow = await trace(endpoint("start"), endpoint("goal"), 1);
  assert.deepEqual(shallow.findings, []);
  assert.match(shallow.diagnostics.join("\n"), /stopped at depth 1/);
  assert.match((await trace(endpoint("goal"), endpoint("goal"))).findings[0]?.text ?? "", /\(0 hops\)$/);
  const ambiguous = await trace(endpoint("same"), endpoint("goal"));
  assert.equal(ambiguous.isError, true);
  assert.match(ambiguous.diagnostics.join("\n"), /Ambiguous.*calls\.ts:5:\d+.*calls\.ts:6:\d+/);
  const missing = await trace(endpoint("start"), endpoint("goal"), undefined, null);
  assert.equal(missing.isError, true);
  assert.match(missing.diagnostics.join("\n"), /No TypeScript semantic backend/);
  const invalid = await trace(endpoint("start", "..\\calls.ts"), endpoint("goal"));
  assert.equal(invalid.isError, true);
  assert.match(invalid.diagnostics.join("\n"), /project-relative/);
});
