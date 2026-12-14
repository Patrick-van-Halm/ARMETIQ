// Cleans git and command output for the git and check tools: no headers, hashes or escape codes,
// only what changed or failed.
import { randomUUID } from "node:crypto";

const checkoutLogs = new Map();
const recentLogLimit = 64;

// Recovery handles grant access only to logs issued by the current tool process.
export function checkoutLogReference(path) {
  if (process.env.ARMETIQ_STACK_DIRECT !== "1" || !path) return path;
  const reference = `checkout-log-${randomUUID()}.txt`;
  checkoutLogs.set(reference, path);
  if (checkoutLogs.size > recentLogLimit) checkoutLogs.delete(checkoutLogs.keys().next().value);
  return reference;
}

export const checkoutLogPath = (reference) => checkoutLogs.get(reference);

export const list = (items, max = 12) => items.length > max ? `${items.slice(0, max).join(", ")}, +${items.length - max} more` : items.join(", ");

const kinds = { M: "modified", A: "added", D: "deleted", R: "renamed", C: "copied", T: "type changed" };
const conflicts = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);
export const diffHeader = /^diff --(git|cc|combined) (.+)$/m;

export function cleanStatus(porcelain) {
  const rows = porcelain.split("\n").filter(Boolean);
  const branchLine = rows[0]?.startsWith("## ") ? rows.shift().slice(3) : "";
  const branch = branchLine.replace(/^No commits yet on (\S+)/, "$1 (no commits yet)")
    .replace(/\.\.\.(\S+)/, " (tracks $1)").replace(/\[(.*)\]/, "($1)");
  const groups = new Map();
  for (const row of rows) {
    const [x, y, path] = [row[0], row[1], row.slice(3).replace(/^"|"$/g, "")];
    const key = conflicts.has(x + y) ? "conflict" : x === "?" ? "Untracked"
      : `${kinds[y !== " " ? y : x] ?? "changed"}${x !== " " ? (y === " " ? " (staged)" : " (partly staged)") : ""}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(path);
  }
  const body = [...groups].map(([key, paths]) => `${key[0].toUpperCase()}${key.slice(1)}: ${list(paths, 30)}`);
  return [`Branch ${branch || "unknown"}`, ...(body.length ? body : ["Working tree clean"])].join("\n");
}

export function cleanDiff(diff, maxChars = 8_000) {
  const out = [];
  let added = 0;
  let removed = 0;
  let files = 0;
  let columns = 0;
  for (const line of diff.split("\n")) {
    const header = diffHeader.exec(line);
    if (header) {
      files++;
      columns = 0;
      const [, kind, paths] = header;
      const [, a, b] = kind === "git" ? /^"?a\/(.+?)"? "?b\/(.+?)"?$/.exec(paths) ?? [] : [];
      out.push("", `== ${a && b && a !== b ? `${a} → ${b}` : b ?? paths.replace(/^"|"$/g, "")} ==`);
    } else if (line.startsWith("\\ No newline") || (!columns && /^(index |--- |\+\+\+ |similarity index|rename (from|to) |old mode|new mode)/.test(line))) continue;
    else if (line.startsWith("new file mode")) out.push("(new file)");
    else if (line.startsWith("deleted file mode")) out.push("(deleted)");
    else if (line.startsWith("Binary files")) out.push("(binary)");
    else if (line.startsWith("@@")) {
      const [, markers, start, context] = /^(@{2,}) (?:-\S+ )+\+(\d+)(?:,\d+)? \1 ?(.*)$/.exec(line) ?? [];
      if (markers) columns = markers.length - 1;
      out.push(`@@ line ${start ?? "?"}${context ? ` · ${context.trim()}` : ""}`);
    } else {
      const prefix = line.slice(0, columns);
      if (prefix.includes("+")) added++;
      if (prefix.includes("-")) removed++;
      out.push(line);
    }
  }
  if (!files) return "No changes.";
  let body = out.join("\n").trim();
  if (body.length > maxChars) body = `${body.slice(0, maxChars)}\n[Diff clipped at ${maxChars / 1000} KB. Pass path to see one file.]`;
  return `${files} file${files === 1 ? "" : "s"}, +${added} −${removed}\n${body}`;
}

const failureLine = /\b(fail(?:ed|ure|ures|ing)?|errors?|exception|traceback|assert(?:ion)?(?:error)?|expected|received|panic(?:ked)?|not ok)\b|^\s*at .+:\d+|\S+\.\w+[:(]\d+/i;
const summaryLine = /^\s*(?:# (?:tests|pass|fail|suites|cancelled|skipped|todo)\s+\d+|(?:Test Suites|Tests|Snapshots):|=+ .*\b(?:passed|failed|error)\b.*=+|Ran \d+ tests?|test result:|\d+ (?:passing|failing|pending)\b)/i;
const stripAnsi = (value) => value.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");

export function summarizeRun(output, maxChars = 3_000) {
  const clean = stripAnsi(output).replace(/\r\n?/g, "\n").trimEnd();
  if (clean.length <= maxChars) return { body: clean, clipped: false };
  const lines = clean.split("\n");
  const diagnostics = new Set();
  const totals = new Set();
  lines.forEach((line, index) => {
    if (summaryLine.test(line)) totals.add(index);
    else if (failureLine.test(line) || /^(?:OK|FAILED)\b/.test(line)) {
      for (let i = index; i <= Math.min(lines.length - 1, index + 2); i++) diagnostics.add(i);
    }
  });
  const selected = new Map();
  let budget = maxChars;
  const retain = (index) => {
    if (selected.has(index)) return;
    const line = lines[index].slice(0, 300);
    // Allow room for the line break and an omission marker.
    if (line.length + 3 > budget) return;
    selected.set(index, line);
    budget -= line.length + 3;
  };
  for (const index of [...totals].reverse()) retain(index);
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 6); i--) retain(i);
  for (const index of diagnostics) retain(index);
  const out = [];
  let previous = -1;
  for (const [index, line] of [...selected].sort(([a], [b]) => a - b)) {
    if (index > previous + 1) out.push("…");
    out.push(line);
    previous = index;
  }
  return { body: out.join("\n"), clipped: true };
}

