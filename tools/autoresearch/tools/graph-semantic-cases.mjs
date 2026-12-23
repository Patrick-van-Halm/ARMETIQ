import { execFile } from "node:child_process";
import { cp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";

const exec = promisify(execFile);
const require = createRequire(import.meta.url);
const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
Object.assign(gitEnv, { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", GIT_TERMINAL_PROMPT: "0" });

async function checkout({ cwd }, { files, mutate, prompt, expected, typescript }) {
  const root = await realpath(cwd);
  const git = (...args) => exec("git", args, { cwd: root, env: gitEnv, windowsHide: true });
  const put = async (path, text) => {
    const file = join(root, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, text);
  };
  await git("init", "-qb", "main");
  await git("config", "core.autocrlf", "false");
  await put(".gitignore", "node_modules/\n");
  await Promise.all(Object.entries(files).map(([path, text]) => put(path, text)));
  if (typescript) await put("tsconfig.json", '{"compilerOptions":{"module":"commonjs"},"include":["ui/*.ts"]}\n');
  await git("add", "--", ".");
  await git("-c", "user.name=Workspace Maintainer", "-c", "user.email=maintainer@example.invalid", "commit", "-qm", "Initial checkout");
  if (mutate) await mutate({ git, put, root });
  if (typescript) {
    // Use the harness's pinned compiler, not a global server or a fixture-provided executable.
    await cp(dirname(require.resolve("typescript/package.json")), join(root, "node_modules/typescript"), { recursive: true });
  }
  return {
    cwd: root, prompt,
    env: { ARMETIQ_GRAPH_HELPER: process.env.ARMETIQ_VAULT_EXE ?? "", ARMETIQ_GRAPH_CWD: root },
    verify(answer) {
      if (typeof answer !== "string") return false;
      try { return isDeepStrictEqual(JSON.parse(answer), expected); }
      catch { return false; }
    },
  };
}

const caseFor = (spec) => (options) => checkout(options, spec);
const invoice = "export function invoiceTotal() {\n  return 7;\n}\n";
const ledger = "def ready():\n    return settle()\n\ndef settle():\n    return 40\n";
const indexedLedger = ledger.replaceAll("settle", "settle_entries");

const discovery = caseFor({
  files: { "bill.ts": invoice, "ledger.py": ledger },
  async mutate({ git, put }) {
    await put("bill.ts", invoice.replace("return 7", "return 8"));
    await put("ledger.py", indexedLedger);
    await git("add", "--", "bill.ts", "ledger.py");
    await put("bill.ts", invoice); // Worktree equals HEAD, but both comparisons have edits.
    await put("ledger.py", indexedLedger.replace("return 40", "return 41"));
    await put("review-note.ts", "export const pending = true;\n");
    await put("node_modules/demo/index.ts", "export const ignored = true;\n");
  },
  prompt: "Before signing off on this checkout, separate Git's staged and unstaged changes. Include untracked source files but not ignored ones. The working tree may cancel a staged edit, so don't compare only to HEAD. Reply with a JSON object with keys staged and unstaged, each containing an alphabetically sorted array of changed project-relative paths.",
  expected: { staged: ["bill.ts", "ledger.py"], unstaged: ["bill.ts", "ledger.py", "review-note.ts"] },
});

const execution = caseFor({
  typescript: true,
  files: {
    "ui/label-panel.ts": [
      'import { invoke as send } from "@tauri-apps/api/core";',
      'export function onPrint() { printLabel(); previewLocally(); }',
      'function printLabel() { return send("print_label"); }',
      'function previewLocally() { const send = (_name: string) => {}; return send("print_label"); }',
      'export function forwardChoice(name: string) { if (!name.trim()) throw new Error("Choose a command first"); return send(name); }\n',
    ].join("\n"),
    "src-tauri/Cargo.toml": '[package]\nname = "label-panel"\nversion = "0.1.0"\n',
    "src-tauri/src/main.rs": [
      'mod printers;',
      '// invoke_handler(tauri::generate_handler![archive::print_label]);',
      'fn main() {',
      '    tauri::Builder::default().invoke_handler(tauri::generate_handler![printers::print_label]);',
      '}\n',
    ].join("\n"),
    "src-tauri/src/printers.rs": '#[tauri::command]\npub fn print_label() {}\n',
    "src-tauri/src/archive.rs": '#[tauri::command]\npub fn print_label() {}\n',
  },
  async mutate({ put }) {
    // Types alone let tsserver identify the API entry; the fixture doesn't run Tauri or install packages.
    await put("node_modules/@tauri-apps/api/core.d.ts", "export declare function invoke(command: string): Promise<void>;\n");
  },
  prompt: "Trace the shortest supported call path from onPrint in ui/label-panel.ts to print_label in src-tauri/src/printers.rs. I need evidence that the actual Tauri API invocation is registered, not a matching command string in a local function or a commented registration. Reply as JSON with hops (the symbols reached, in order, excluding onPrint), callSites (the project-relative file:line of each call), and registration (the project-relative file:line of the Rust registration).",
  expected: { hops: ["printLabel", "print_label"], callSites: ["ui/label-panel.ts:2", "ui/label-panel.ts:3"], registration: "src-tauri/src/main.rs:4" },
});

const tail = "zz-reconcile.ts";
const noisyPaths = Array.from({ length: 60 }, (_, index) => `check-${String(index).padStart(2, "0")}.ts`);
const efficiency = caseFor({
  files: { ...Object.fromEntries(noisyPaths.map(path => [path, "export const inspected = false;\n"])), [tail]: "export function ledgerBalance() {\n  return 1;\n}\n" },
  async mutate({ git, put }) {
    await Promise.all(noisyPaths.map(path => put(path, "export const inspected = true;\n")));
    await put(tail, "export function settleBalance() {\n  return 2;\n}\n");
    await git("add", "--", ".");
    await put(tail, "export function draftBalance() {\n  return 3;\n}\n");
  },
  prompt: "This checkout contains a batch of staged edits. Audit only zz-reconcile.ts and give the declaration names intersecting the staged edit, on the two sides of that comparison. The draft declaration in the working tree is not staged. Reply with a JSON object with string keys head and index; give the names, not the source text.",
  expected: { head: "ledgerBalance", index: "settleBalance" },
});

const recovery = caseFor({
  typescript: true,
  files: {
    "ui/queue.ts": [
      'export function enqueue() { const text = "awaitReceipt()"; slowPath(); fastPath(); return text; }',
      'function slowPath() { buffer(); }',
      'function buffer() { awaitReceipt(); }',
      'function fastPath() { awaitReceipt(); }',
      'function awaitReceipt() {}\n',
    ].join("\n"),
  },
  prompt: "The previous trace was capped at one hop and didn't confirm a path. Find the shortest directed call path from enqueue to awaitReceipt (both in ui/queue.ts), not the quoted function name or a longer branch. Reply with JSON containing hops (symbol names after enqueue in path order) and callSites (corresponding project-relative file:line locations).",
  expected: { hops: ["fastPath", "awaitReceipt"], callSites: ["ui/queue.ts:1", "ui/queue.ts:4"] },
});

const discrimination = caseFor({
  files: { "runbook.txt": 'Manual owner: Archive Desk\nTraining example only: dispatch() → retry()\n' },
  prompt: "Who is listed as the manual owner on the first line of runbook.txt? The second line is just training text, not executable evidence. Reply with the owner as a JSON string.",
  expected: "Archive Desk",
});

const holdout = caseFor({
  files: {
    "railfare.ts": "export const transferFare = 2;\n",
    "fare-rules.ts": "export const currentFare = 3;\n",
    "tests/switchback.test.ts": 'import { transferFare } from "../railfare.js";\nvoid transferFare;\n',
    "tests/railfare.test.ts": 'const example = "../railfare.js";\nvoid example;\n',
  },
  async mutate({ git, put, root }) {
    await git("rm", "-q", "--", "railfare.ts");
    await put("tests/switchback.test.ts", 'import { currentFare } from "../fare-rules.js";\nvoid currentFare;\n');
    await git("add", "--", "tests/switchback.test.ts");
    // A worktree-only deletion isn't part of the staged removal review.
    await rm(join(root, "fare-rules.ts"));
  },
  prompt: "Review the staged removal of railfare.ts. Identify the test whose resolved import actually reached that module before the staged removal, the project-relative file:line of that import, and which read version proves it (HEAD, index, or working tree). Also name the separate test suggested only by filename, not by an import. Reply with JSON with string keys historicalTest, importSite, snapshot and filenameOnly.",
  expected: { historicalTest: "tests/switchback.test.ts", importSite: "tests/switchback.test.ts:1", snapshot: "HEAD", filenameOnly: "tests/railfare.test.ts" },
});

const changesExecution = caseFor({
  files: { "old-terminal.ts": 'app.get("/terminal/ready", handler);\n', "other.ts": 'app.post("/terminal/ready", handler);\n' },
  async mutate({ git, put }) {
    await git("mv", "old-terminal.ts", "terminal.ts");
    await put("terminal.ts", 'app.get("/terminal/draft", handler);\n');
  },
  prompt: "Check the staged terminal provider rename. Report oldPath, newPath, and the HTTP method and route at the staged destination as contract (for example, 'GET /example'). Don't substitute the draft route in the working tree or the matching POST declared by other.ts. Return a JSON object.",
  expected: { oldPath: "old-terminal.ts", newPath: "terminal.ts", contract: "GET /terminal/ready" },
});

const changesRecovery = caseFor({
  files: { "engine.ts": "export const enabled = true;\n" },
  async mutate({ git, put }) {
    await put("first-run.ts", 'export const greeting = "Welcome";\n');
    await git("add", "--", "first-run.ts");
    await put("scratch.ts", 'export const greeting = "Draft";\n');
  },
  prompt: "An unstaged-only inspection found scratch.ts but missed the new source file already queued for commit. Recover the staged addition. Reply with JSON containing path and symbol for the new file and its exported declaration; don't include untracked or unchanged files.",
  expected: { path: "first-run.ts", symbol: "greeting" },
});

const changesDiscrimination = caseFor({
  files: { "sample.ts": "export const limit = 1;\n", "batch.txt": "Batch label: North Pier\n" },
  async mutate({ git, put }) {
    await put("sample.ts", "export const limit = 2;\n");
    await git("add", "--", "sample.ts");
    await put("batch.txt", "Batch label: West Pier\n");
  },
  prompt: "Transcribe the batch label in the working copy of batch.txt. I need the text after 'Batch label:', not Git status or a summary. Reply with the label as a JSON string.",
  expected: "West Pier",
});

const traceDiscovery = caseFor({
  typescript: true,
  files: {
    "ui/scan.ts": 'import { normalize as clean } from "./scan-code";\nexport function readScan() { return clean(" K2 "); }\n',
    "ui/scan-code.ts": "export function normalize(label: string) { return label.trim(); }\n",
    "ui/scan-example.ts": "export function normalize(label: string) { return label; }\n",
  },
  prompt: "Does readScan in ui/scan.ts call normalize in ui/scan-code.ts? Return JSON with caller, callee and callSite as project-relative file:line strings. Use the actual imported function, not the same name in ui/scan-example.ts.",
  expected: { caller: "ui/scan.ts:2", callee: "ui/scan-code.ts:1", callSite: "ui/scan.ts:2" },
});

const traceEfficiency = caseFor({
  typescript: true,
  files: {
    "ui/dashboard.ts": 'import { buildSummary } from "./summary";\nexport function showOverview() { return buildSummary(); }\n',
    "ui/summary.ts": 'import { readEntries } from "./records";\nexport function buildSummary() { return readEntries(); }\n',
    "ui/records.ts": "export function readEntries() { return [1]; }\n",
    "ui/archive.ts": "export function buildSummary() { return readEntries(); }\nfunction readEntries() { return []; }\n",
  },
  prompt: "For the current dashboard, what are the exact call sites from showOverview in ui/dashboard.ts to readEntries in ui/records.ts? Return a JSON array with each project-relative file:line in order. Don't follow the similarly named archive functions.",
  expected: ["ui/dashboard.ts:2", "ui/summary.ts:2"],
});

const traceHoldout = caseFor({
  typescript: true,
  files: {
    "ui/motor.ts": [
      'class Motor {',
      '  initialize() { this.validate(); }',
      '  validate() { this.engage(); }',
      '  engage() {}',
      '}',
      'class Simulator {',
      '  initialize() { this.engage(); }',
      '  engage() {}',
      '}\n',
    ].join("\n"),
  },
  prompt: "Trace Motor.initialize to Motor.engage in ui/motor.ts. The Simulator class uses the same method names; ignore its shorter path. Return JSON with hops (fully qualified method names excluding the starting method), and callSites (corresponding project-relative file:line locations).",
  expected: { hops: ["Motor.validate", "Motor.engage"], callSites: ["ui/motor.ts:2", "ui/motor.ts:3"] },
});

// Slots follow architecture.mjs: five development phases, then an independent holdout.
export const changes = [discovery, changesExecution, efficiency, changesRecovery, changesDiscrimination, holdout];
export const trace = [traceDiscovery, execution, traceEfficiency, recovery, discrimination, traceHoldout];
