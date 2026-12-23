import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { workspacePathProblem } from "./code-navigation.js";
import { graphGitBinary, graphGitEnv, scopePathspec } from "./graph-git-env.js";
import { importPathEligible, maxImportFiles } from "./graph-import-scan.js";

const limitBytes = 512 * 1024;
const utf8 = new TextDecoder("utf-8", { fatal: true });
const compare = ["--no-ext-diff", "--no-textconv", "--no-color", "--relative", "--ignore-submodules=none", "-M"];

function changesGit(binary, cwd, args, signal, { stdin, maxBuffer = 32 * 1024 * 1024, allowEmpty = false } = {}) {
  signal?.throwIfAborted();
  return new Promise((done, fail) => {
    const child = execFile(binary, ["-c", "core.fsmonitor=false", ...args], { cwd, env: graphGitEnv(), signal, maxBuffer, encoding: "buffer", timeout: 10_000, windowsHide: true }, (error, stdout) => {
      if (!error || (allowEmpty && error.code === 1)) done(stdout);
      else fail(error);
    });
    if (stdin !== undefined) {
      child.stdin.on("error", fail);
      child.stdin.end(stdin);
    }
  });
}

function pathKey(path) {
  return path && !/[\\\x00-\x1f\x7f\ufffd]/u.test(path) && !path.includes(":") &&
    path.split("/").every((part) => part && part !== "." && part !== ".." && part.toLowerCase() !== ".git");
}

function rawChanges(raw, stage) {
  const fields = raw.toString().split("\0");
  const changes = [];
  for (let i = 0; i + 1 < fields.length;) {
    const metadata = fields[i++];
    const kind = metadata.split(" ").at(-1)?.[0];
    const path = fields[i++];
    const next = kind === "R" || kind === "C" ? fields[i++] : path;
    if (!metadata.startsWith(":") || !pathKey(path) || !pathKey(next)) continue;
    const old = kind === "A" || kind === "U" ? undefined : path;
    const current = kind === "D" || kind === "U" ? undefined : next;
    changes.push({ stage, path: next, old, current, kind });
  }
  return changes;
}

function patchPath(value) {
  if (value === "/dev/null") return undefined;
  if (!value.startsWith('"')) return value.replace(/\t$/, "").slice(2);
  // core.quotePath=true encodes non-ASCII path bytes as octal escapes.
  const chars = value.slice(1, value.lastIndexOf('"')).match(/\\[0-7]{3}|\\.|[^\\]/g) ?? [];
  return Buffer.from(chars.map((char) => char.length === 4 ? parseInt(char.slice(1), 8) : char.charCodeAt(char.length - 1))).toString().slice(2);
}

function patchRanges(raw) {
  const ranges = new Map();
  let old, current, body, map;
  for (const line of raw.toString().split("\n")) {
    if (line.startsWith("diff --git ")) {
      old = current = map = undefined;
      body = false;
    } else if (!body && line.startsWith("--- ")) old = patchPath(line.slice(4));
    else if (!body && line.startsWith("+++ ")) current = patchPath(line.slice(4));
    else if (line.startsWith("@@ ")) {
      const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (!hunk) continue;
      body = true;
      if (!map) {
        map = { old: [], current: [] };
        ranges.set(`${old ?? ""}\0${current ?? ""}`, map);
      }
      for (const [side, first, count] of [["old", hunk[1], hunk[2]], ["current", hunk[3], hunk[4]]]) {
        if (count !== "0") map[side].push([Number(first), Number(first) + Number(count ?? 1) - 1]);
      }
    }
  }
  return ranges;
}

async function baseRef(git) {
  const head = await git(["rev-parse", "--verify", "--quiet", "HEAD"]).catch(() => undefined);
  if (head) {
    const oid = head.toString().trim();
    await git(["cat-file", "-e", `${oid}^{tree}`]);
    return oid;
  }
  const ref = (await git(["symbolic-ref", "-q", "HEAD"])).toString().trim();
  if (!ref.startsWith("refs/heads/")) throw new Error("Invalid unborn branch");
  // --exists distinguishes an absent ref (2) from a broken ref or another lookup failure (1).
  const missing = await git(["show-ref", "--exists", ref]).then(() => false, (error) => error.code === 2);
  if (!missing) throw new Error("HEAD is unavailable");
  return null;
}

async function noFilters(git) {
  const names = await git(["config", "--null", "--name-only", "--get-regexp", "^filter\\..*\\.(clean|process|required)$"], { allowEmpty: true });
  return [...new Set(names.toString().split("\0").filter(Boolean))].flatMap((key) => ["-c", `${key}=${key.endsWith(".required") ? "false" : ""}`]);
}

const permitted = (cwd, path) => pathKey(path) && !workspacePathProblem(resolve(cwd, path));

async function readStage(cwd, git, stage, head, filters, diagnostics, filesOnly) {
  const selection = stage === "staged" ? ["--cached", ...(head ? [head] : [])] : [];
  const args = [...filters, "-c", "core.quotePath=true", "diff", ...selection, ...compare];
  // Restrict Git's own diff reads as well as the paths returned below.
  const pathspec = scopePathspec(cwd);
  const [raw, untracked, patch] = await Promise.all([
    git([...args, "--raw", "-z", "--", ...pathspec]),
    stage === "unstaged" ? git(["ls-files", "--others", "--exclude-standard", "-z", "--", ...pathspec]) : undefined,
    filesOnly ? undefined : git([...args, "--patch", "--unified=0", "--src-prefix=a/", "--dst-prefix=b/", "--", ...pathspec])
      .catch(() => { diagnostics.push(`${stage}: Git hunk ranges are unavailable; affected files have file-only evidence.`); }),
  ]);
  const ranges = patch ? patchRanges(patch) : new Map();
  const tracked = rawChanges(raw, stage).map((change) => ({
    ...change, ranges: ranges.get(`${change.old ?? ""}\0${change.current ?? ""}`),
  }));
  const added = untracked?.toString().split("\0").filter(pathKey).map((path) => ({ stage, path, current: path, kind: "?" })) ?? [];
  const valid = [...tracked, ...added].filter(({ path, old }) => permitted(cwd, path) && (!old || permitted(cwd, old)));
  if (valid.length < tracked.length + added.length) diagnostics.push(`${stage}: some changed paths are outside the authorized checkout scope.`);
  return valid;
}

export async function changedSnapshots(cwd, scope, signal, filesOnly = false) {
  if (workspacePathProblem(cwd)) throw new Error("Git checkout outside authorized scope");
  const binary = graphGitBinary(cwd);
  const git = (args, opts) => changesGit(binary, cwd, args, signal, opts);
  const diagnostics = [];
  if ((await git(["rev-parse", "--show-prefix", "--is-inside-work-tree"])).toString().replaceAll("\r\n", "\n") !== "\ntrue\n") {
    throw new Error("Not a Git checkout root");
  }
  const filters = await noFilters(git);
  if (filters.length && scope !== "staged") diagnostics.push("Git content filters were disabled for read-only observation; filtered files may differ from normal Git output.");
  let head;
  const selected = scope === "both" ? ["staged", "unstaged"] : [scope];
  if (selected.includes("staged")) {
    try { head = await baseRef(git); }
    catch { diagnostics.push("staged: HEAD snapshot is unavailable; staged changes could not be compared."); }
  }
  const observations = await Promise.all(selected.map(async (stage) => {
    if (stage === "staged" && head === undefined) return null;
    try { return await readStage(cwd, git, stage, head, filters, diagnostics, filesOnly); }
    catch { diagnostics.push(`${stage}: Git comparison is unavailable.`); return null; }
  }));
  signal?.throwIfAborted();
  return { git, head, diagnostics, changes: observations.flatMap((rows) => rows ?? []), failed: observations.every((rows) => rows === null) };
}

export async function snapshotFiles(cwd, git, snapshot, head) {
  if (snapshot === "HEAD" && head === null) return { files: new Map(), truncated: false };
  const raw = snapshot === "HEAD" ? await git(["ls-tree", "-r", "-z", head]) : await git(["ls-files", "--stage", "-z"]);
  const files = new Map();
  let truncated = false;
  for (const row of raw.toString().split("\0")) {
    const tab = row.indexOf("\t");
    if (tab < 0) continue;
    const path = row.slice(tab + 1);
    if (!pathKey(path)) { truncated = true; continue; }
    if (workspacePathProblem(resolve(cwd, path))) continue;
    const [mode, typeOrOid, oidOrStage] = row.slice(0, tab).split(" ");
    if (!mode.startsWith("100") || !importPathEligible(path) || (snapshot === "HEAD" ? typeOrOid !== "blob" : oidOrStage !== "0")) continue;
    if (files.size === maxImportFiles) { truncated = true; break; }
    files.set(path, snapshot === "HEAD" ? oidOrStage : typeOrOid);
  }
  return { files, truncated };
}

function sourceText(raw) {
  if (raw.includes(0)) return null;
  try { return utf8.decode(raw); }
  catch { return null; }
}

export async function snapshotTexts(cwd, git, files, paths) {
  // Recheck at the blob boundary: a listed path can become unauthorized before enrichment.
  const allowed = paths.filter((path) => permitted(cwd, path));
  const ids = [...new Set(allowed.map((path) => files.get(path)).filter(Boolean))];
  if (!ids.length) return new Map();
  const data = (await git(["cat-file", "--batch-check=%(objectname) %(objectsize)"], { stdin: `${ids.join("\n")}\n` })).toString();
  const sizes = new Map(data.trim().split("\n").map((row) => row.split(" ")).filter(([, size]) => /^\d+$/.test(size) && Number(size) <= limitBytes));
  if (!sizes.size) return new Map();
  const raw = await git(["cat-file", "--batch"], { stdin: `${[...sizes.keys()].join("\n")}\n` });
  const texts = new Map();
  let offset = 0;
  while (offset < raw.length) {
    const newline = raw.indexOf(10, offset);
    if (newline < 0) break;
    const [oid, type, count] = raw.toString("ascii", offset, newline).split(" ");
    const size = Number(count);
    if (type !== "blob" || sizes.get(oid) !== count || newline + size + 1 >= raw.length) break;
    texts.set(oid, sourceText(raw.subarray(newline + 1, newline + 1 + size)));
    offset = newline + size + 2;
  }
  return new Map(allowed.map((path) => [path, texts.get(files.get(path)) ?? null]));
}

export async function workingText(cwd, path, signal) {
  if (!permitted(cwd, path)) return null;
  const file = resolve(cwd, path);
  try {
    const [canonical, entry] = await Promise.all([realpath(file), lstat(file)]);
    if (!entry.isFile() || canonical !== file) return null;
    const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
    const fd = await open(file, flags);
    try {
      const info = await fd.stat();
      if (!info.isFile() || info.ino !== entry.ino || info.dev !== entry.dev || info.size > limitBytes || await realpath(file) !== file) return null;
      const raw = Buffer.alloc(info.size + 1);
      let size = 0;
      while (size < raw.length) {
        signal?.throwIfAborted();
        const { bytesRead } = await fd.read(raw, size, raw.length - size, size);
        if (!bytesRead) break;
        size += bytesRead;
      }
      return size <= limitBytes ? sourceText(raw.subarray(0, size)) : null;
    } finally { await fd.close(); }
  } catch (error) {
    signal?.throwIfAborted();
    if (error?.name === "AbortError") throw error;
    return null;
  }
}
