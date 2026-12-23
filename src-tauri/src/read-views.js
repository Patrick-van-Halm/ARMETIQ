// Pure helpers for the read and edit wrappers in file-tools.js: argument parsing, recovery hints,
// line numbers, a head-and-tail view of long files, and pattern matches inside one file.
import { blockHeader, indentOf, matchBlocks } from "./enclosing-blocks.js";

export const message = (error) => (error instanceof Error ? error.message : String(error));

// "path" or "path:start-end" (also "path:start" to read from that line).
export function parseRange(spec) {
  const match = /^(.+?):(\d+)(?:-(\d+))?$/.exec(spec);
  if (!match) return { path: spec };
  const offset = Number(match[2]);
  return { path: match[1], offset, ...(match[3] && { limit: Math.max(1, Number(match[3]) - offset + 1) }) };
}

// Project manifests a model guesses at to learn the language and test command; project_info answers that.
const manifests =
  /(?:^|[\\/])(?:package\.json|pyproject\.toml|setup\.(?:cfg|py)|requirements[\w-]*\.txt|tox\.ini|pytest\.ini|Cargo\.toml|go\.mod|pom\.xml|build\.gradle(?:\.kts)?|Makefile|tsconfig\.json|deno\.jsonc?)$/;
export const missingManifestHint = (path, error) =>
  /ENOENT|not found/i.test(message(error)) && manifests.test(path ?? "")
    ? new Error(`${message(error)}\nNo ${path.split(/[\\/]/).pop()} here. Use project_info for the languages, scripts and test command instead of guessing files.`)
    : error;

export function editAnchorHint(error) {
  const text = message(error);
  const missing = /^Could not find (?:the exact text|edits\[\d+\]) in /i.test(text);
  const ambiguous = /^Found \d+ occurrences of (?:the text|edits\[\d+\]) in /i.test(text);
  if (!missing && !ambiguous) return error;
  const context = ambiguous ? " Include a distinctive adjacent line in both oldText and newText." : "";
  return new Error(`${text}\nRead a small range around the target. Copy the file text into oldText without the displayed line numbers, preserving indentation and newlines.${context}`, { cause: error });
}

// Edits grouped by file, in first-seen order; an edit without a path changes the main file.
export function byFile(path, edits) {
  const files = new Map([[path, []]]);
  for (const { path: other, ...replacement } of edits) {
    const key = other ?? path;
    if (!files.has(key)) files.set(key, []);
    files.get(key).push(replacement);
  }
  return [...files].filter(([, list]) => list.length).map(([file, list]) => ({ path: file, edits: list }));
}

const numbered = (lines, first) => lines.map((line, index) => `${first + index}: ${line}`).join("\n");
const splitLines = (text) => {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines.length > 1 && lines.at(-1) === "") lines.pop();
  return lines;
};

// A ranged read with line numbers, so answers cite lines without counting. Pi's closing
// "[... Use offset=N ...]" note stays unnumbered.
export function numberRange(text, offset = 1) {
  const note = /\n\n(\[(?:Showing lines \d+-\d+ of \d+(?: \(50(?:\.0)? ?KB limit\))?|\d+ more lines in file)\. Use offset=\d+ to continue\.\])$/.exec(text);
  const body = note ? text.slice(0, note.index) : text;
  return `${numbered(splitLines(body), offset)}${note ? `\n\n${note[1]}` : ""}`;
}

// In-memory sources have no Pi file reader to select the range before numbering.
export function readTextRange(text, offset = 1, limit = 2000) {
  const lines = splitLines(text);
  if (offset > lines.length) throw new Error(`Offset ${offset} is beyond end of body (${lines.length} lines total).`);
  const start = offset - 1;
  let end = start;
  let bytes = 0;
  while (end < lines.length && end - start < Math.min(limit, 2000)) {
    bytes += Buffer.byteLength(lines[end]) + 1;
    if (bytes > viewBytes) break;
    end++;
  }
  if (end === start) throw new Error(`Line ${offset} exceeds 50 KB. Use pattern to find an excerpt.`);
  const note = end < lines.length ? `\n\n[Showing lines ${offset}-${end} of ${lines.length}. Use offset=${end + 1} to continue.]` : "";
  return numbered(lines.slice(start, end), offset) + note;
}

// The outermost declarations in lines [from, to), with their line numbers.
export function outline(lines, from, to, max = 40) {
  const heads = [];
  for (let index = from; index < to; index++) if (blockHeader.test(lines[index])) heads.push(index);
  if (!heads.length) return [];
  const base = Math.min(...heads.map((index) => indentOf(lines[index])));
  const top = heads.filter((index) => indentOf(lines[index]) <= base + 4);
  const shown = top.slice(0, max).map((index) => `${index + 1}: ${lines[index].trim().slice(0, 120)}`);
  if (top.length > max) shown.push(`… ${top.length - max} more`);
  return shown;
}

const viewLines = 200;
const headTailAfter = 450;
const viewBytes = 50 * 1024;

// A whole-file read of a long file: the first and last 200 lines, numbered, and an outline of the
// lines between. null keeps Pi's own read.
export function headTail(text) {
  const lines = splitLines(text);
  if (lines.length <= headTailAfter) return null;
  const end = lines.length - viewLines;
  const map = outline(lines, viewLines, end);
  const view = [
    numbered(lines.slice(0, viewLines), 1),
    `[… lines ${viewLines + 1}-${end} not shown (${end - viewLines} lines). ${map.length ? "Outline:" : "Read them with offset and limit."}]`,
    ...map.map((line) => `  ${line}`),
    ...(map.length ? ["[Read a part with offset and limit.]"] : []),
    numbered(lines.slice(end), end + 1),
  ].join("\n");
  return Buffer.byteLength(view) > viewBytes ? null : view;
}

const patternChars = 12_000;
const patternMatches = 30;

// Lines of one file that match a regex, shown inside their enclosing blocks. Case-insensitive unless
// the pattern has an unescaped capital letter.
export function patternView(text, path, pattern) {
  let regex;
  try {
    regex = new RegExp(pattern, /(?<!\\)[A-Z]/.test(pattern) ? "" : "i");
  } catch (error) {
    throw new Error(`Invalid pattern: ${message(error)}`);
  }
  const lines = splitLines(text);
  const matches = [];
  let total = 0;
  for (let index = 0; index < lines.length; index++) {
    if (!regex.test(lines[index])) continue;
    total++;
    if (matches.length < patternMatches) matches.push(index);
  }
  if (!total) return `No lines in ${path} match ${pattern}.`;
  const more = total > matches.length ? `\n[${total - matches.length} more matches. Narrow the pattern.]` : "";
  const blocks = matchBlocks(path, lines, matches);
  if (blocks.length <= patternChars) return `${blocks}${more}`;
  return `${matches.map((index) => `${index + 1}: ${lines[index].slice(0, 300)}`).join("\n")}\n[Blocks too long to show; read a range with offset and limit.]${more}`;
}
