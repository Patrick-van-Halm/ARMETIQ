import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { workspacePathProblem } from "./code-navigation.js";
import { inside } from "./lsp-roots.js";

const instructionFile = /(^|\/)(AGENTS|CLAUDE|GEMINI)\.md$|^\.github\/copilot-instructions\.md$|^\.github\/instructions\/.+\.md$|^\.(cursor|windsurf|clinerules|kiro)\/.+\.(md|mdc)$|^\.cursorrules$/i;
const maxInstructionBytes = 256 * 1024;
const maxSourceFiles = 20_000;
const maxSourceBytes = 1024 * 1024;
const largeTokens = 8_000;
const builtins = new Set(["Reflect", "Object", "Array", "JSON", "Math", "Promise", "console", "process", "window", "document", "String", "Number", "Date", "Map", "Set", "Error", "Buffer", "React"]);
const fileName = /\.(md|mdc|mdx|txt|json|jsonc|ya?ml|toml|ini|cfg|env|lock|[cm]?[jt]sx?|rs|py|go|java|kt|cs|csproj|sln|rb|php|sh|ps1|html|css|scss|sql|proto|xml|gradle|swift|c|h|cpp|hpp|vue|svelte)$/i;

function git(cwd, args) {
  return new Promise((done) => {
    execFile("git", args, { cwd, maxBuffer: 32 * 1024 * 1024, timeout: 10_000, windowsHide: true }, (error, stdout) => done(error ? null : stdout));
  });
}

const looksLikePath = (text) => !/\s|:\/\/|[*{}<>$|`'"]|^[-@#]|^\.\.\.$/.test(text) && text.length < 200 &&
  (text.includes("/") ? /[A-Za-z0-9_]/.test(text) : fileName.test(text) && /^[\w.-]+$/.test(text) && !/^\d/.test(text));
const looksLikeSymbol = (text) => /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*\(\)$/.test(text) ||
  (/^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/.test(text) && /[a-z][A-Z]|^[A-Z][a-z]+[A-Z]/.test(text) && !fileName.test(text));

// Code spans and link targets, with their line numbers.
function references(text) {
  const rows = [];
  text.split(/\r?\n/).forEach((line, index) => {
    for (const [, span] of line.matchAll(/`([^`\n]+)`/g)) rows.push({ line: index + 1, text: span.trim(), kind: "code" });
    for (const [, target] of line.matchAll(/\]\(([^)\s#]+)(?:#[^)]*)?\)/g)) rows.push({ line: index + 1, text: target, kind: "link" });
  });
  return rows;
}

async function exists(path) {
  return Boolean(await stat(path).catch(() => null));
}

async function sourceText(cwd, files) {
  const chunks = [];
  for (const file of files.slice(0, maxSourceFiles)) {
    if (instructionFile.test(file) || /\.(md|mdx|txt|lock|svg|png|jpe?g|gif|ico|woff2?)$/i.test(file)) continue;
    const info = await stat(join(cwd, file)).catch(() => null);
    if (!info?.isFile() || info.size > maxSourceBytes) continue;
    chunks.push(await readFile(join(cwd, file), "utf8").catch(() => ""));
  }
  return chunks.join("\n");
}

// Checks instruction files against the checkout: dead paths, missing npm scripts, unknown symbols, size and repetition.
export async function auditInstructions(cwd, path) {
  const listed = await git(cwd, ["ls-files", "-co", "--exclude-standard", "-z"]);
  if (listed === null) return "Could not list files with Git.";
  const files = listed.split("\0").filter((file) => file && !workspacePathProblem(join(cwd, file)));
  let targets = files.filter((file) => instructionFile.test(file));
  if (path) {
    const wanted = resolve(cwd, path);
    if (!inside(cwd, wanted)) return "Pass an instruction file inside the workspace.";
    targets = [relative(cwd, wanted).replaceAll("\\", "/")];
  }
  if (!targets.length) return "No agent instruction files found (AGENTS.md, CLAUDE.md, GEMINI.md, Copilot, Cursor, Windsurf, Cline or Kiro rules).";
  const manifest = join(cwd, "package.json");
  const scripts = workspacePathProblem(manifest) ? {} : JSON.parse(await readFile(manifest, "utf8").catch(() => "{}"))?.scripts ?? {};
  let source;
  const lineOwners = new Map();
  const reports = [];
  for (const target of targets) {
    const file = join(cwd, target);
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) {
      reports.push(`${target}: missing`);
      continue;
    }
    if (info.size > maxInstructionBytes) {
      reports.push(`${target}: ${info.size} bytes; too large to audit`);
      continue;
    }
    const text = await readFile(file, "utf8");
    const findings = [];
    const seen = new Set();
    for (const { line, text: value, kind } of references(text)) {
      const key = `${kind}:${value}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const script = /^npm run ([\w:.-]+)/.exec(value)?.[1];
      if (script && !Object.hasOwn(scripts, script)) {
        findings.push(`  ${line}: npm script "${script}" is not in package.json`);
        continue;
      }
      const clean = value.replace(/^\.\//, "").replace(/:\d+(:\d+)?$/, "");
      if ((kind === "link" && !/^[a-z]+:/i.test(clean)) || (kind === "code" && looksLikePath(clean))) {
        const local = [resolve(dirname(file), clean), resolve(cwd, clean.replace(/^\//, ""))];
        const candidates = local.filter((candidate) => !workspacePathProblem(candidate));
        if (candidates.length && !(await Promise.all(candidates.map(exists))).some(Boolean)) findings.push(`  ${line}: path ${value} does not exist`);
        continue;
      }
      if (kind === "code" && looksLikeSymbol(value)) {
        const name = value.replace(/\(\)$/, "");
        if (builtins.has(name.split(".")[0])) continue;
        source ??= await sourceText(cwd, files);
        const last = name.split(".").at(-1);
        if (!new RegExp(`(?<![\\w$])${last.replace(/\$/g, "\\$")}(?![\\w$])`).test(source)) {
          findings.push(`  ${line}: symbol ${value} not found in source files (text match; may be stale)`);
        }
      }
    }
    const lines = text.split(/\r?\n/);
    for (const row of lines.map((entry) => entry.trim()).filter((entry) => entry.length > 40)) {
      if (!lineOwners.has(row)) lineOwners.set(row, new Set());
      lineOwners.get(row).add(target);
    }
    const tokens = Math.ceil(text.length / 4);
    const lineCount = lines.length - (lines.at(-1) === "" ? 1 : 0);
    const size = `${lineCount} line${lineCount === 1 ? "" : "s"}, ~${tokens} tokens${tokens > largeTokens ? " (large; loaded into every session)" : ""}`;
    reports.push([`${target}: ${size}, ${findings.length ? `${findings.length} finding${findings.length === 1 ? "" : "s"}` : "no stale references"}`, ...findings.slice(0, 40)].join("\n"));
  }
  const repeated = [...lineOwners].filter(([, owners]) => owners.size > 1);
  if (repeated.length) {
    reports.push(`${repeated.length} line${repeated.length === 1 ? "" : "s"} repeated across instruction files:`,
      ...repeated.slice(0, 10).map(([line, owners]) => `  "${line.slice(0, 80)}" in ${[...owners].join(", ")}`));
  }
  return reports.join("\n");
}
