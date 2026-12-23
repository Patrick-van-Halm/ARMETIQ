import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { basename, extname, join, relative, resolve } from "node:path";
import { checkWorkspacePath, SymbolLookupError, workspacePathProblem } from "./code-navigation.js";
import { inside } from "./lsp-roots.js";

const testFile = /(^|\/)(__tests__|tests?|specs?)\/|[._-](test|spec|tests)\.[^/.]+$|(^|\/)test_[^/]+\.py$|_test\.(go|py|rb|exs?)$|Tests?\.(cs|java|kt|swift)$/i;
const scriptFiles = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);
// Stems too common to tie a test to one module by name.
const genericStems = new Set(["index", "main", "mod", "lib", "util", "utils", "types", "app", "init", "__init__", "setup", "config", "test", "tests", "common", "helpers"]);
const maxTestFiles = 3_000;
const maxTestBytes = 512 * 1024;
const maxImportDepth = 3;
const maxImporters = 300;
const shown = 40;

function git(cwd, args, signal) {
  return new Promise((done, fail) => {
    execFile("git", args, { cwd, signal, maxBuffer: 32 * 1024 * 1024, timeout: 10_000, windowsHide: true }, (error, stdout) => {
      if (error) fail(new SymbolLookupError("Could not list files with Git. Pass path to a changed file."));
      else done(stdout);
    });
  });
}

// Paths from `git status -z`; a rename lists its new path first and its old path next.
export function changedPaths(status) {
  const paths = [];
  const entries = status.split("\0");
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.length < 4) continue;
    paths.push(entry.slice(3));
    if (/^[RC]/.test(entry)) i++;
  }
  return paths;
}

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

async function importGraph(navigator, cwd, changed, isTest, signal) {
  const found = new Map();
  for (const file of changed.filter((entry) => scriptFiles.has(extname(entry).toLowerCase()))) {
    const seen = new Set([navigator.file(file)]);
    let frontier = [navigator.file(file)];
    for (let depth = 1; depth <= maxImportDepth && frontier.length && seen.size < maxImporters; depth++) {
      const next = [];
      for (const current of frontier) {
        for (const importer of await navigator.importers(current, signal).catch(() => [])) {
          if (seen.has(importer) || workspacePathProblem(importer)) continue;
          seen.add(importer);
          next.push(importer);
          const label = navigator.label(importer);
          if (isTest(label) && !found.has(label)) found.set(label, `imports ${file}${depth > 1 ? ` (depth ${depth})` : ""}`);
        }
      }
      frontier = next;
    }
  }
  return found;
}

export const isAffectedTestFile = (file) => testFile.test(file);

export function testNameMatcher(changed) {
  const stems = [...new Set(changed.map((file) => basename(file, extname(file))))]
    .filter((stem) => stem.length >= 3 && !genericStems.has(stem.toLowerCase()));
  if (!stems.length) return null;
  const patterns = stems.map((stem) => [stem, new RegExp(`(^|[^\\w-])${escape(stem)}([^\\w-]|$)`)]);
  return (text) => patterns.find(([, pattern]) => pattern.test(text))?.[0];
}

async function nameMatches(cwd, changed, tests, known, signal) {
  const found = new Map();
  const match = testNameMatcher(changed);
  if (!match) return found;
  for (const test of tests.slice(0, maxTestFiles)) {
    signal?.throwIfAborted();
    if (known.has(test)) continue;
    const file = join(cwd, test);
    const info = await stat(file).catch(() => null);
    if (!info?.isFile() || info.size > maxTestBytes) continue;
    const text = await readFile(file, { encoding: "utf8", signal }).catch(() => "");
    const hit = match(text);
    if (hit) found.set(test, `mentions ${hit}`);
  }
  return found;
}

async function inlineTests(cwd, changed, signal) {
  const found = [];
  for (const file of changed.filter((entry) => extname(entry) === ".rs")) {
    const text = await readFile(join(cwd, file), { encoding: "utf8", signal }).catch(() => "");
    if (/#\[(cfg\()?test\)?\]/.test(text)) found.push(file);
  }
  return found;
}

// Tests reached from changed files: import graph for JS/TS, then name matches for everything else.
export async function affectedTests({ cwd, path, navigator, signal }) {
  let changed;
  if (path) {
    const file = resolve(cwd, path.replace(/^@/, ""));
    if (!inside(cwd, file)) throw new SymbolLookupError("Pass a file inside the workspace.");
    checkWorkspacePath(file);
    changed = [relative(cwd, file).replaceAll("\\", "/")];
  } else {
    changed = changedPaths(await git(cwd, ["status", "--porcelain=v1", "-z", "--untracked-files=all"], signal));
    changed = changed.filter((file) => !workspacePathProblem(join(cwd, file)));
    if (!changed.length) return "No changed files. Pass path to check one file.";
  }
  const files = (await git(cwd, ["ls-files", "-co", "--exclude-standard", "-z"], signal)).split("\0").filter(Boolean);
  const tests = files.filter((file) => isAffectedTestFile(file) && !workspacePathProblem(join(cwd, file)));
  const isTest = isAffectedTestFile;
  const direct = new Map(changed.filter(isTest).map((file) => [file, "changed"]));
  const graph = navigator ? await importGraph(navigator, cwd, changed, isTest, signal) : new Map();
  for (const file of direct.keys()) graph.delete(file);
  const names = await nameMatches(cwd, changed.filter((file) => !isTest(file)), tests, new Set([...direct.keys(), ...graph.keys()]), signal);
  const inline = await inlineTests(cwd, changed, signal);
  const list = (map) => [...map].slice(0, shown).map(([file, reason]) => `  ${file} — ${reason}`)
    .concat(map.size > shown ? [`  [+${map.size - shown} more]`] : []);
  const covered = new Set([...graph.values(), ...names.values()].map((reason) => reason.replace(/^(imports|mentions) /, "").replace(/ \(depth \d+\)$/, "")));
  const untested = changed.filter((file) => !isTest(file) && !inline.includes(file) &&
    !covered.has(file) && !covered.has(basename(file, extname(file))));
  const sections = [
    `${changed.length} changed file${changed.length === 1 ? "" : "s"}: ${changed.slice(0, 10).join(", ")}${changed.length > 10 ? ", …" : ""}`,
    ...(direct.size ? ["Changed test files:", ...list(direct)] : []),
    ...(graph.size ? ["Tests reached through imports (TypeScript server):", ...list(graph)] : []),
    ...(names.size ? ["Tests that mention a changed module by name (text match, unverified):", ...list(names)] : []),
    ...(inline.length ? ["Changed Rust files with inline tests:", ...inline.map((file) => `  ${file}`)] : []),
    ...(untested.length ? [`No test found for: ${untested.slice(0, 15).join(", ")}${untested.length > 15 ? ", …" : ""}`] : []),
  ];
  if (!direct.size && !graph.size && !names.size && !inline.length) sections.push("No affected tests found. Tests outside common naming patterns are not detected.");
  return sections.join("\n");
}
