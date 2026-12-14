import { readFile, realpath, stat, writeFile } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { checkWorkspacePath, SymbolLookupError } from "./code-navigation.js";
import { inside } from "./lsp-roots.js";

const maxEditFiles = 200;
const maxPreviewGroups = 40;
const maxFileBytes = 2 * 1024 * 1024;

// Start offset of each line. LSP treats \r\n, \r and \n as one line break.
function lineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === "\r" && text[i + 1] === "\n") i++;
    if (char === "\r" || char === "\n") starts.push(i + 1);
  }
  return starts;
}

function lineEnd(text, starts, line) {
  let end = line + 1 < starts.length ? starts[line + 1] : text.length;
  while (end > starts[line] && (text[end - 1] === "\n" || text[end - 1] === "\r")) end--;
  return end;
}

function offsetOf(text, starts, { line, character }, file) {
  if (!Number.isSafeInteger(line) || !Number.isSafeInteger(character) || line < 0 || character < 0 || line >= starts.length) {
    throw new SymbolLookupError(`An edit points outside ${file}. The file may have changed; retry.`);
  }
  return Math.min(starts[line] + character, lineEnd(text, starts, line));
}

// Converts an LSP WorkspaceEdit. File creation, renames and deletions are refused, not skipped.
export function editsFromWorkspaceEdit(edit, toPath) {
  const edits = [];
  const add = (uri, changes) => {
    const file = toPath(uri);
    if (!file) throw new SymbolLookupError("The edit targets a file outside the local file system.");
    for (const { range, newText } of changes ?? []) edits.push({ file, range, newText: String(newText ?? "") });
  };
  for (const change of edit?.documentChanges ?? []) {
    if (change?.kind) throw new SymbolLookupError(`The edit would ${change.kind} a file. Apply that change manually.`);
    add(change.textDocument?.uri, change.edits);
  }
  if (!edit?.documentChanges) for (const [uri, changes] of Object.entries(edit?.changes ?? {})) add(uri, changes);
  return edits;
}

// Converts TypeScript server FileCodeEdits (1-based lines and offsets).
export function editsFromTsChanges(changes) {
  const point = ({ line, offset }) => ({ line: line - 1, character: offset - 1 });
  return (changes ?? []).flatMap(({ fileName, textChanges }) => (textChanges ?? []).map(({ start, end, newText }) =>
    ({ file: fileName, range: { start: point(start), end: point(end) }, newText: String(newText ?? "") })));
}

// Reads every target and applies edits in memory. Nothing is written yet.
export async function planEdits(edits, workspace, signal) {
  if (!edits.length) throw new SymbolLookupError("The server returned no changes.");
  const root = await realpath(workspace);
  const byFile = new Map();
  for (const edit of edits) {
    const file = resolve(edit.file);
    if (!byFile.has(file)) byFile.set(file, []);
    byFile.get(file).push(edit);
  }
  if (byFile.size > maxEditFiles) throw new SymbolLookupError(`The change touches ${byFile.size} files, more than ${maxEditFiles}. Narrow it.`);
  const plan = [];
  for (const [path, fileEdits] of byFile) {
    signal?.throwIfAborted();
    checkWorkspacePath(path);
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) throw new SymbolLookupError(`The change needs a new or missing file (${path}). Apply it manually.`);
    const file = await realpath(path);
    const label = relative(root, file).replaceAll("\\", "/");
    if (!inside(root, file) || /(^|\/)node_modules\//.test(label)) {
      throw new SymbolLookupError(`The change touches ${file}, outside the workspace sources. Nothing was changed.`);
    }
    if (info.size > maxFileBytes) throw new SymbolLookupError(`${label} exceeds 2 MiB. Nothing was changed.`);
    const before = await readFile(file, { encoding: "utf8", signal });
    const starts = lineStarts(before);
    const spans = fileEdits.map(({ range, newText }) => ({
      start: offsetOf(before, starts, range.start, label), end: offsetOf(before, starts, range.end, label), newText,
    })).sort((a, b) => a.start - b.start || a.end - b.end);
    for (let i = 1; i < spans.length; i++) {
      if (spans[i].start < spans[i - 1].end) throw new SymbolLookupError(`The server returned overlapping edits for ${label}. Nothing was changed.`);
    }
    let after = before;
    for (const span of [...spans].reverse()) after = after.slice(0, span.start) + span.newText + after.slice(span.end);
    if (after !== before) plan.push({ file, label, before, after, spans, starts });
  }
  if (!plan.length) throw new SymbolLookupError("The change would not modify any file.");
  return plan;
}

// Before/after lines for each run of nearby edits.
export function describePlan(plan, heading) {
  const count = plan.reduce((sum, { spans }) => sum + spans.length, 0);
  const rows = [`${heading}: ${count} edit${count === 1 ? "" : "s"} in ${plan.length} file${plan.length === 1 ? "" : "s"}`];
  let groups = 0;
  for (const { label, before, spans, starts } of plan) {
    rows.push(label);
    const lineOf = (offset) => {
      let low = 0;
      let high = starts.length - 1;
      while (low < high) {
        const mid = (low + high + 1) >> 1;
        if (starts[mid] <= offset) low = mid;
        else high = mid - 1;
      }
      return low;
    };
    // An edit that ends at a line start (a whole-line deletion) does not touch that line.
    const endLine = ({ start, end }) => end > start && starts.includes(end) ? lineOf(end) - 1 : lineOf(end);
    for (let i = 0; i < spans.length;) {
      const first = lineOf(spans[i].start);
      let last = endLine(spans[i]);
      let j = i + 1;
      while (j < spans.length && lineOf(spans[j].start) <= last + 1) last = Math.max(last, endLine(spans[j++]));
      if (++groups <= maxPreviewGroups) {
        const from = starts[first];
        const to = lineEnd(before, starts, last);
        let replaced = before.slice(from, to);
        for (const span of spans.slice(i, j).reverse()) {
          replaced = replaced.slice(0, span.start - from) + span.newText + replaced.slice(span.end - from);
        }
        const clip = (text) => {
          const lines = text.split(/\r\n|\r|\n/);
          if (lines.length > 1 && lines.at(-1) === "") lines.pop();
          return lines.slice(0, 4).map((line) => line.trim().slice(0, 160));
        };
        rows.push(...clip(before.slice(from, to)).map((line, index) => `  ${first + index + 1} - ${line}`));
        rows.push(...clip(replaced).map((line) => `     + ${line}`));
      }
      i = j;
    }
  }
  if (groups > maxPreviewGroups) rows.push(`[Showing ${maxPreviewGroups} of ${groups} changed regions.]`);
  return rows.join("\n");
}

// Refuses to write if any target changed since planning.
export async function writePlan(plan, signal) {
  for (const { file, label, before } of plan) {
    checkWorkspacePath(file);
    if (await readFile(file, { encoding: "utf8", signal }) !== before) {
      throw new SymbolLookupError(`${label} changed after the preview. Nothing was written; retry.`);
    }
  }
  const attempted = [];
  try {
    for (const entry of plan) {
      signal?.throwIfAborted();
      checkWorkspacePath(entry.file);
      attempted.push(entry);
      await writeFile(entry.file, entry.after, "utf8");
    }
  } catch (error) {
    // The failing write may have already truncated its file.
    const restored = await Promise.allSettled(attempted.map(({ file, before }) => writeFile(file, before, "utf8")));
    const unrestored = attempted.filter((_, index) => restored[index].status === "rejected").map(({ label }) => label);
    const rollback = unrestored.length ? `Could not restore: ${unrestored.map((label) => JSON.stringify(label)).join(", ")}.`
      : attempted.length ? "Written files were restored." : "Nothing was written.";
    throw new SymbolLookupError(`Could not write ${error instanceof Error ? error.message : "the change"}. ${rollback}`);
  }
  return plan.map(({ file }) => file);
}
