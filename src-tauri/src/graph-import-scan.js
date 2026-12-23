import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { checkWorkspacePath, workspacePathProblem } from "./code-navigation.js";
import { graphGitBinary, graphGitEnv, scopePathspec } from "./graph-git-env.js";
import { pythonImportMask } from "./graph-import-lexical.js";
import { localImportScanner, localImportSource } from "./graph-import-local.js";

export const maxImportFiles = 20_000;
export const maxImportHits = 12_000;
const maxLine = 600;
const maxSource = 512 * 1024;
const maxSourceTotal = 32 * 1024 * 1024;
const scanTimeout = 60_000;
const batchSize = 24;
const git = promisify(execFile);
const excluded = /(?:^|\/)(?:\.git|node_modules|dist|target)(?:\/|$)|(?:\.min\.js|\.map|\.lock|(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml))$/;
const unsupportedPath = /[\\:\0]|(?:^|\/)(?:\.{1,2})?(?:\/|$)/;
const importLine = /^\s*(?:import(?:\s|["'(])|from\s|module\s|export\s.*\bfrom\s|}\s*from\s|(?:pub(?:\([^)]*\))?\s+)?(?:mod\s+[^;]+;|use\s+(?:crate|super)\s*::)|(?:[\w.]+\s+)?"[^"]+"\s*(?:\/\/.*)?$)|\b(?:import|require)\s*\(|\binclude_str\s*!|\/\*|\*\/|`|\b(?:br|cr|r)#*"|"#+|\\$|"@\/\*"|"(?:\.\/)?src\/\*"/;
const multiline = /^\s*(?:(?:pub(?:\([^)]*\))?\s+)?use\s+(?:crate|super)\s*::[^;]*|(?:import|export)\s+(?:type\s*)?\{[^"';]*)$|\b(?:import|require)\s*(?:\([^);]*)?$|\binclude_str\s*!\s*(?:\([^);]*)?$/;

export const ordinal = (a, b) => a < b ? -1 : a > b ? 1 : 0;
export const importPathEligible = (path) => !unsupportedPath.test(path) && !excluded.test(path);
export const importSource = (path) => importPathEligible(path) && (
  /\.(?:[cm]?[jt]sx?|rs|pyi?|go)$|(?:^|\/)(?:go\.mod|tsconfig\.json)$/.test(path) || localImportSource(path)
);

export function scanImportText(file, text, limit = maxImportHits) {
  const hits = [];
  let linesTruncated = false;
  let after = -1;
  const rows = text.split(/\r?\n/);
  const scanLocal = localImportScanner(file);
  const python = pythonImportMask(file);
  for (const [index, source] of rows.entries()) {
    const raw = python ? python(source).code : source;
    const local = scanLocal?.(raw, maxLine);
    if (scanLocal) {
      if (!local?.length) continue;
    } else {
      if (multiline.test(raw)) after = index + 8;
      if (!importLine.test(raw) && index > after) continue;
    }
    if (hits.length >= limit) return { hits, hitsTruncated: true, linesTruncated };
    if (raw.length > maxLine) linesTruncated = true;
    hits.push({ file, line: index + 1, text: raw.slice(0, maxLine), ...(local && { local }) });
  }
  return { hits, hitsTruncated: false, linesTruncated };
}

export const importHits = (file, text) => scanImportText(file, text).hits;

async function runGit(cwd, args, signal) {
  const env = graphGitEnv();
  const { stdout } = await git(graphGitBinary(cwd), ["-c", "core.fsmonitor=false", ...args], {
    cwd, signal, env, encoding: "utf8", maxBuffer: 8 * 1024 * 1024, timeout: 10_000, windowsHide: true,
  });
  return stdout;
}

async function listFiles(cwd, signal) {
  const root = await runGit(cwd, ["rev-parse", "--show-prefix", "--is-inside-work-tree"], signal);
  if (root.replaceAll("\r\n", "\n") !== "\ntrue\n") throw new Error("Not a Git checkout root");
  const exclusions = scopePathspec(cwd);
  const output = await runGit(cwd, ["ls-files", "-zt", "--cached", "--deleted", "--others", "--exclude-standard", "--", ".", ...exclusions], signal);
  const files = new Set();
  const deleted = new Set();
  for (const entry of output.split("\0")) {
    const path = entry.slice(2);
    if (!importPathEligible(path)) continue;
    if (entry.startsWith("H ") || entry.startsWith("? ")) files.add(path);
    if (entry.startsWith("R ")) deleted.add(path);
  }
  for (const path of deleted) files.delete(path);
  return [...files].sort(ordinal);
}

async function checkedFile(cwd, file) {
  const path = join(cwd, file);
  checkWorkspacePath(path);
  const info = await lstat(path);
  // Refuse to read symbolic links (including directory junctions) and nonfiles.
  if (!info.isFile() || await realpath(path) !== path) return { excluded: file };
  return { path, info };
}

async function fileSource(cwd, file, remaining, signal) {
  try {
    if (signal.aborted) return { unavailable: file };
    const checked = await checkedFile(cwd, file);
    if (checked.excluded) return checked;
    if (!importSource(file)) return { file };
    const { path, info } = checked;
    if (info.size > maxSource) return { file, omitted: "large or binary sources omitted" };
    if (info.size > remaining) return { file, omitted: "source byte cap" };
    const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
    const handle = await open(path, flags);
    try {
      const current = await handle.stat();
      if (!current.isFile() || current.ino !== info.ino || current.dev !== info.dev || await realpath(path) !== path)
        return { excluded: file };
      if (current.size > maxSource) return { file, omitted: "large or binary sources omitted" };
      if (current.size > remaining) return { file, omitted: "source byte cap" };
      const buffer = Buffer.alloc(current.size + 1);
      let size = 0;
      while (size < buffer.length) {
        signal.throwIfAborted();
        const { bytesRead } = await handle.read(buffer, size, buffer.length - size, size);
        if (!bytesRead) break;
        size += bytesRead;
      }
      if (size > current.size) return { file, omitted: "sources changed during scan" };
      const bytes = buffer.subarray(0, size);
      return bytes.includes(0) ? { file, size, omitted: "large or binary sources omitted" } : { file, text: bytes.toString("utf8"), size };
    } finally {
      await handle.close();
    }
  } catch {
    return { unavailable: file };
  }
}

export async function workingImportData(cwd, signal) {
  const timer = AbortSignal.timeout(scanTimeout);
  const combined = signal ? AbortSignal.any([signal, timer]) : timer;
  let files;
  let root;
  try {
    checkWorkspacePath(cwd);
    root = await realpath(cwd);
    checkWorkspacePath(root);
    files = await listFiles(root, combined);
  } catch {
    signal?.throwIfAborted();
    return { files: [], hits: [], diagnostics: ["Import scan unavailable: Git checkout could not be enumerated within its limits."], failed: true };
  }
  const eligible = [];
  const hits = [];
  const excludedFiles = new Set();
  const unavailable = new Set();
  const reasons = new Set();
  let bytes = 0;
  let scanned = 0;
  let sources = 0;
  if (files.length > maxImportFiles) reasons.add(`file cap (${maxImportFiles})`);
  const bound = files.slice(0, maxImportFiles).filter((file) => !workspacePathProblem(join(root, file)));
  for (let index = 0; index < bound.length; index += batchSize) {
    if (combined.aborted) break;
    const remaining = maxSourceTotal - bytes;
    const batch = await Promise.all(bound.slice(index, index + batchSize).map((file) => fileSource(root, file, remaining, combined)));
    signal?.throwIfAborted();
    for (const record of batch) {
      if (record.excluded) excludedFiles.add(record.excluded);
      else if (record.unavailable) {
        unavailable.add(record.unavailable);
        reasons.add("unreadable paths");
        if (importSource(record.unavailable)) sources++;
      } else {
        eligible.push(record.file);
        if (!importSource(record.file)) continue;
        sources++;
        if (bytes + (record.size ?? 0) > maxSourceTotal) {
          bytes = maxSourceTotal;
          reasons.add("source byte cap");
        } else if (record.omitted) {
          bytes += record.size ?? 0;
          reasons.add(record.omitted);
        } else {
          bytes += record.size;
          scanned++;
          const parsed = scanImportText(record.file, record.text, maxImportHits - hits.length);
          hits.push(...parsed.hits);
          if (parsed.hitsTruncated) reasons.add(`hit cap (${maxImportHits})`);
          if (parsed.linesTruncated) reasons.add(`line length cap (${maxLine})`);
        }
      }
    }
  }
  signal?.throwIfAborted();
  if (timer.aborted) reasons.add("scan timeout");
  const failed = !scanned && (sources > 0 || timer.aborted);
  const diagnostics = reasons.size ? [`Import scan ${failed ? "unavailable" : "partial"}: ${[...reasons].join(", ")}.`] : [];
  if (excludedFiles.size) diagnostics.push("Symbolic links and nonfile entries excluded from file traversal.");
  return { files: eligible, hits, excludedFiles, unavailable, diagnostics, failed, partial: reasons.size > 0 };
}

export async function ignoredImportPath(cwd, path, signal) {
  if (workspacePathProblem(join(cwd, path))) return true;
  try {
    await runGit(cwd, ["check-ignore", "-q", "--", path], signal);
    return true;
  } catch {
    signal?.throwIfAborted();
    return false;
  }
}
