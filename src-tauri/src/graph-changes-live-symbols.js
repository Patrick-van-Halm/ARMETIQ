import { workingText } from "./graph-changes-git.js";

const maxRequests = 8;
const maxSymbols = 2_000;
const namePattern = /^[\p{ID_Start}_$][\p{ID_Continue}$]*(?:(?:::|\.)[\p{ID_Start}_$][\p{ID_Continue}$]*)*/u;

function cleanName(value) {
  if (typeof value !== "string") return undefined;
  const name = namePattern.exec(value)?.[0];
  if (!name || name.length > 120 || !/^(?:$|\(|\s*:)/.test(value.slice(name.length))) return undefined;
  return name;
}

const coordinate = (value) => Number.isSafeInteger(value) && value >= 0;

function documentRows(symbols, touched, lineCount) {
  const rows = [];
  let partial = symbols.length > maxSymbols;
  for (const item of symbols.slice(0, maxSymbols)) {
    const name = cleanName(item?.name);
    const names = Array.isArray(item?.names) && item.names.length <= 16 ? item.names.map(cleanName) : [];
    const fullName = names.length && names.every(Boolean) ? names.join(".") : name;
    const start = item?.range?.start?.line;
    const end = item?.range?.end?.line;
    const endColumn = item?.range?.end?.character;
    const line = item?.position?.line;
    if (!fullName || fullName.length > 256 || !coordinate(line) || line >= lineCount) { partial = true; continue; }
    const validRange = coordinate(start) && coordinate(end) && coordinate(endColumn) && start <= line &&
      (line < end || (line === end && (endColumn > 0 || start === end))) && end < lineCount;
    const first = validRange ? start + 1 : line + 1;
    const last = validRange && end > start && endColumn === 0 ? end : validRange ? end + 1 : line + 1;
    if (touched(first, last)) {
      rows.push({ name: fullName, line: line + 1, basis: validRange ? "LSP document symbol" : "LSP declaration line" });
      if (!validRange) partial = true;
    }
  }
  return { rows, partial };
}

export function liveSymbolReader(cwd, external, signal) {
  let remaining = maxRequests;
  return async (path, text, touched) => {
    if (!external) return { reason: "no active language-server session" };
    if (!remaining) return { reason: `live symbol request cap (${maxRequests})` };
    remaining--;
    signal?.throwIfAborted();
    const deadline = AbortSignal.timeout(1_000);
    const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
    try {
      if (await workingText(cwd, path, stop) === text) {
        const { rows, lines } = await external.run({ action: "graphSymbols", path }, stop);
        const snapshot = text.split(/\r\n|\r|\n/);
        if (!stop.aborted && Array.isArray(rows) && Array.isArray(lines) && lines.length === snapshot.length &&
            snapshot.every((line, index) => line === lines[index]) && await workingText(cwd, path, stop) === text && !stop.aborted) {
          return documentRows(rows, touched, lines.length);
        }
      }
    } catch {
      signal?.throwIfAborted();
    }
    return { reason: "no eligible live document at the exact working-tree version" };
  };
}
