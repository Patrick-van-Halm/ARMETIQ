import { readFile, realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { SymbolLookupError } from "./code-navigation.js";
import { fileKey } from "./lsp-project.js";
import { inside } from "./lsp-roots.js";

const maxBodyLines = 400;
const maxReferenceFileBytes = 2 * 1024 * 1024;
export function utf16Column(line, offset, bytes = false) {
  const problem = `Invalid ${bytes ? "UTF-8 byte" : "ccls"} column. The source may have changed; retry or use read or grep.`;
  if (typeof line !== "string" || !Number.isSafeInteger(offset) || offset < 0) throw new SymbolLookupError(problem);
  let count = 0;
  let column = 0;
  for (const char of line) {
    if (count === offset) return column;
    count += bytes ? Buffer.byteLength(char, "utf8") : 1;
    if (count > offset) break;
    column += char.length;
  }
  if (count === offset) return column;
  throw new SymbolLookupError(problem);
}

export function extract(lines, range, { diskUtf32Navigation, byteColumns, inclusiveBodyEnd } = {}) {
  const { start, end } = range;
  const last = Math.min(end.line, lines.length - 1, start.line + maxBodyLines - 1);
  const body = lines.slice(start.line, last + 1);
  const column = ({ line, character }) => diskUtf32Navigation || byteColumns
    ? utf16Column(lines[line], character, byteColumns) : character;
  const startColumn = column(start);
  if (last === end.line) {
    const endColumn = column(end) + (inclusiveBodyEnd ? 1 : 0);
    body[body.length - 1] = (body.at(-1) ?? "").slice(0, endColumn);
  }
  if (body.length) body[0] = body[0].slice(startColumn);
  return `${body.join("\n")}${last < Math.min(end.line, lines.length - 1) ? `\n[Showing ${maxBodyLines} lines. Use read with offset=${last + 2}.]` : ""}`;
}

export function locationsOf(entries, project, workspace) {
  const locations = new Map();
  for (const entry of entries ?? []) {
    const uri = entry.targetUri ?? entry.uri;
    if (!uri?.startsWith("file:")) continue;
    const path = project.filePath(uri);
    if (!path) continue;
    const file = resolve(path);
    if (workspace && !inside(workspace, file)) continue;
    const position = (entry.targetSelectionRange ?? entry.targetRange ?? entry.range)?.start;
    if (!position || !Number.isSafeInteger(position.line) || !Number.isSafeInteger(position.character) || position.line < 0 || position.character < 0) continue;
    const key = `${fileKey(file)}:${position.line}:${position.character}`;
    locations.set(key, { file, position });
  }
  return [...locations.values()];
}

export async function referenceLabels(page, project, workspace, label, signal) {
  const knownLines = new Map();
  const labels = [];
  for (const { file, position } of page) {
    let column = position.character;
    if (project.server.diskUtf32Navigation || project.server.byteColumns) {
      let lines = knownLines.get(file) ?? project.files.get(fileKey(file))?.lines;
      if (!lines) {
        const canonical = await realpath(file);
        const info = await stat(canonical);
        if (!inside(workspace, canonical) || !info.isFile() || info.size > maxReferenceFileBytes) {
          throw new SymbolLookupError("Could not verify the source for a reference. Use read or grep.");
        }
        lines = (await readFile(canonical, { encoding: "utf8", signal })).split(/\r\n|\r|\n/);
      }
      knownLines.set(file, lines);
      column = utf16Column(lines[position.line], column, project.server.byteColumns);
    }
    labels.push(`${label(file)}:${position.line + 1}:${column + 1}`);
  }
  return labels;
}
