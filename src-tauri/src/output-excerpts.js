export function compactPreview(text) {
  const lines = text.split("\n");
  const rows = [];
  for (let i = 0; i < lines.length;) {
    const line = lines[i++];
    let count = 1;
    while (i < lines.length && lines[i] === line) {
      count++;
      i++;
    }
    const group = `${line} [×${count}]`;
    if (line.trim() && group.length < (line.length + 1) * count - 1) rows.push(group);
    else rows.push(...lines.slice(i - count, i));
  }
  return rows.join("\n");
}

// Exact source excerpts. Offsets refer to the original text, not the preview.
export function search(text, regex, offset, context, limit) {
  regex.lastIndex = offset;
  const groups = [];
  let count = 0;
  let budget = limit;
  let next;
  for (let match; (match = regex.exec(text));) {
    if (!match[0]) regex.lastIndex++;
    const start = Math.max(0, match.index - context);
    const end = Math.min(text.length, match.index + match[0].length + context);
    const label = `@${match.index}`;
    const labelSize = label.length + 2;
    if (count === 20 || budget <= labelSize + 12) {
      next = match.index;
      break;
    }
    const room = budget - labelSize - 9;
    const before = Math.min(Math.floor(room / 3), Math.max(0, room - match[0].length));
    const shownStart = Math.max(start, match.index - before);
    const shownEnd = Math.min(end, shownStart + room);
    const last = groups.at(-1);
    const matchEnd = match.index + match[0].length;
    // A match clipped by this page's leftover budget moves to the next page when it fits there whole.
    const visible = last && match.index >= last.shownStart && matchEnd <= last.shownEnd;
    if (count && shownEnd < matchEnd && !visible && match[0].length <= limit - labelSize - 9) {
      next = match.index;
      break;
    }
    if (last && shownStart < last.shownEnd) {
      last.labels.push(label);
      last.start = Math.min(last.start, start);
      last.end = Math.max(last.end, end);
      last.shownStart = Math.min(last.shownStart, shownStart);
      last.shownEnd = Math.max(last.shownEnd, shownEnd);
    } else {
      groups.push({ labels: [label], start, end, shownStart, shownEnd });
    }
    count++;
    // Keep paging stable: savings change presentation, not which matches land on this page.
    budget -= labelSize + shownEnd - shownStart + (shownStart > start ? 4 : 0) + (shownEnd < end ? 4 : 0) + 5;
  }
  const hits = groups.map(({ labels, start, end, shownStart, shownEnd }) =>
    `${labels.join(", ")}: ${shownStart > start ? "[…] " : ""}${text.slice(shownStart, shownEnd)}${shownEnd < end ? " […]" : ""}`);
  return { hits, next, count };
}

export function literalPattern(query) {
  return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
}

// Narrow TOON projection: uniform root arrays of scalar records. Leave other JSON alone.
export function compactJsonTable(text, limit) {
  if (text.length > 64_000 || !text.trimStart().startsWith("[")) return null;
  try {
    const rows = JSON.parse(text);
    const isRecord = (row) => row !== null && typeof row === "object" && !Array.isArray(row);
    if (!Array.isArray(rows) || rows.length < 2 || !rows.every(isRecord)) return null;
    const keys = Object.keys(rows[0]);
    if (!keys.length || !keys.every((key) => /^[a-zA-Z_][a-zA-Z_0-9]*$/.test(key))) return null;
    // Reject duplicate keys, rounded numbers and altered escape sequences instead of guessing.
    const compact = text.replace(/"(?:[^"\\]|\\.)*"|[ \t\r\n]+/g, (part) => part[0] === '"' ? part : "");
    if (JSON.stringify(rows) !== compact) return null;
    const cell = (value) => {
      if (typeof value !== "string") return value === null || typeof value === "boolean" || Number.isSafeInteger(value) ? String(value) : null;
      if (!value.isWellFormed() || /[\b\f]/.test(value)) return null;
      return /^[a-zA-Z_][a-zA-Z_0-9.-]*$/.test(value) && !/^(?:true|false|null)$/.test(value) ? value : JSON.stringify(value);
    };
    let result = `[${rows.length}]{${keys.join(",")}}:`;
    for (const row of rows) {
      if (Object.keys(row).length !== keys.length || !keys.every((key) => Object.hasOwn(row, key))) return null;
      const cells = keys.map((key) => cell(row[key]));
      if (cells.includes(null)) return null;
      result += `\n  ${cells.join(",")}`;
      if (result.length > limit || result.length >= compact.length) return null;
    }
    return result;
  } catch {
    return null;
  }
}
