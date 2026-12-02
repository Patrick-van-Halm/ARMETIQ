// grep matches shown inside their enclosing function or block, found by indentation, so a match
// needs no follow-up read of the code around it.
import { readFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";

export const blockHeader = new RegExp(String.raw`^\s*(?:@\w|(?:export|default|pub(?:\([\w:]+\))?|public|private|protected|internal|static|async|abstract|override|final|unsafe|extern)\s+)*` +
  String.raw`(?:def|class|function\*?|fn|func|impl|interface|struct|enum|trait|module|namespace|describe|it|test)\b|` +
  String.raw`^\s*(?:export\s+)?(?:const|let|var)\s+[\w$]+\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|[\w$]+\s*=>)|` +
  String.raw`^(?!\s*(?:if|for|while|switch|catch|with|else|do|try|return|foreach|elif|until)\b)\s*(?:(?:public|private|protected|static|async|override|get|set)\s+)*[\w$<>\[\],.? ]*?[\w$]+\s*\([^;]*\)\s*(?::[^{;=]+)?(?:throws [\w., ]+)?\s*\{\s*$`);
export const indentOf = (line) => /^[ \t]*/.exec(line)[0].replace(/\t/g, "    ").length;
const blank = (line) => !line.trim();
const closing = /^\s*(?:[)\]}]|end\b)/;
const maxBlockLines = 60;

// The line range of the innermost function, class or similar block around a 0-based line index,
// by indentation; a few lines around the match when no block header is found.
export function enclosingRange(lines, index) {
  let start = -1;
  let level = indentOf(lines[index]);
  if (blockHeader.test(lines[index])) start = index;
  for (let i = index - 1; start < 0 && i >= 0; i--) {
    if (blank(lines[i]) || indentOf(lines[i]) >= level) continue;
    level = indentOf(lines[i]);
    if (blockHeader.test(lines[i])) start = i;
    else if (level === 0) break;
  }
  if (start < 0) return [Math.max(0, index - 3), Math.min(lines.length - 1, index + 3)];
  const base = indentOf(lines[start]);
  let end = lines.length - 1;
  let last = start;
  for (let j = start + 1; j < lines.length; j++) {
    if (blank(lines[j])) continue;
    if (indentOf(lines[j]) <= base) {
      end = closing.test(lines[j]) ? j : last;
      break;
    }
    last = j;
  }
  return [start, Math.max(end, index)];
}

function render(path, lines, ranges, matches) {
  const out = [];
  for (const [start, end] of ranges) {
    const hits = matches.filter((line) => line >= start && line <= end);
    out.push(`${path}:${start + 1}-${end + 1} (match ${hits.map((line) => line + 1).join(", ")})`);
    // A long block keeps its header and the lines around each match.
    const shown = new Set([start]);
    if (end - start < maxBlockLines) for (let i = start; i <= end; i++) shown.add(i);
    else for (const hit of hits) for (let i = Math.max(start, hit - 8); i <= Math.min(end, hit + 8); i++) shown.add(i);
    let previous = start - 1;
    for (const i of [...shown].sort((a, b) => a - b)) {
      if (i > previous + 1) out.push("  …");
      out.push(`${String(i + 1).padStart(5)}${matches.includes(i) ? ">" : " "} ${lines[i]}`);
      previous = i;
    }
  }
  return out.join("\n");
}

// Matched 0-based line indexes of one file, merged into enclosing blocks and rendered.
export function matchBlocks(path, lines, matches) {
  const ranges = [];
  for (const [start, end] of matches.filter((line) => line < lines.length).map((line) => enclosingRange(lines, line)).sort((a, b) => a[0] - b[0])) {
    const last = ranges.at(-1);
    if (last && start <= last[1] + 1) last[1] = Math.max(last[1], end);
    else ranges.push([start, end]);
  }
  return render(path, lines, ranges, matches);
}

// grep text is "path:line: text" per match; scope is the absolute searched folder or file.
export async function enclosingBlocks(grepText, scope, maxChars = 12_000) {
  const byFile = new Map();
  for (const line of grepText.split("\n")) {
    const match = /^(.+?):(\d+): /.exec(line);
    if (!match) continue;
    if (!byFile.has(match[1])) byFile.set(match[1], []);
    byFile.get(match[1]).push(Number(match[2]) - 1);
  }
  if (!byFile.size) return null;
  const sections = [];
  let size = 0;
  let omitted = 0;
  for (const [path, matches] of byFile) {
    // A folder search prints paths relative to it; a single-file search prints the file's name.
    const candidates = [isAbsolute(path) ? path : resolve(scope, path), scope];
    let text = null;
    for (const file of candidates) {
      text = await readFile(file, "utf8").catch(() => null);
      if (text !== null) break;
    }
    if (text === null) continue;
    const section = matchBlocks(path, text.replace(/\r\n/g, "\n").split("\n"), matches);
    if (size + section.length > maxChars) {
      omitted += matches.length;
      continue;
    }
    sections.push(section);
    size += section.length;
  }
  if (omitted) sections.push(`[${omitted} more matches omitted. Narrow the path or pattern.]`);
  return sections.join("\n\n");
}
