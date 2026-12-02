// Cleans git and command output for the git and check tools: no headers, hashes or escape codes,
// only what changed or failed.
export const list = (items, max = 12) => items.length > max ? `${items.slice(0, max).join(", ")}, +${items.length - max} more` : items.join(", ");

const kinds = { M: "modified", A: "added", D: "deleted", R: "renamed", C: "copied", U: "conflict", T: "type changed" };

export function cleanStatus(porcelain) {
  const rows = porcelain.split("\n").filter(Boolean);
  const branchLine = rows[0]?.startsWith("## ") ? rows.shift().slice(3) : "";
  const branch = branchLine.replace(/^No commits yet on (\S+)/, "$1 (no commits yet)")
    .replace(/\.\.\.\S+/, "").replace(/\[(.*)\]/, "($1)");
  const groups = new Map();
  for (const row of rows) {
    const [x, y, path] = [row[0], row[1], row.slice(3).replace(/^"|"$/g, "")];
    const key = x === "?" ? "Untracked" : `${kinds[y !== " " ? y : x] ?? "changed"}${x !== " " && x !== "?" ? (y === " " ? " (staged)" : " (partly staged)") : ""}`;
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
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) {
      files++;
      const [, a, b] = /^diff --git "?a\/(.+?)"? "?b\/(.+?)"?$/.exec(line) ?? [];
      out.push("", `== ${a && b && a !== b ? `${a} → ${b}` : b ?? line.slice(11)} ==`);
    } else if (/^(index |--- |\+\+\+ |similarity index|rename (from|to) |old mode|new mode|\\ No newline)/.test(line)) continue;
    else if (line.startsWith("new file mode")) out.push("(new file)");
    else if (line.startsWith("deleted file mode")) out.push("(deleted)");
    else if (line.startsWith("Binary files")) out.push("(binary)");
    else if (line.startsWith("@@")) {
      const [, start, context] = /^@@ -\S+ \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(line) ?? [];
      out.push(`@@ line ${start ?? "?"}${context ? ` · ${context.trim()}` : ""}`);
    } else {
      if (line.startsWith("+")) added++;
      else if (line.startsWith("-")) removed++;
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
  const keep = new Set();
  lines.forEach((line, index) => {
    if (summaryLine.test(line) || /^(?:OK|FAILED)\b/.test(line)) keep.add(index);
    else if (failureLine.test(line)) for (let i = index; i <= Math.min(lines.length - 1, index + 2); i++) keep.add(i);
  });
  for (let i = Math.max(0, lines.length - 6); i < lines.length; i++) keep.add(i);
  const out = [];
  let size = 0;
  let previous = -1;
  for (const index of [...keep].sort((a, b) => a - b)) {
    const line = lines[index].slice(0, 300);
    if (size + line.length > maxChars) {
      out.push("…");
      break;
    }
    if (index > previous + 1) out.push("…");
    out.push(line);
    size += line.length + 1;
    previous = index;
  }
  return { body: out.join("\n"), clipped: true };
}

