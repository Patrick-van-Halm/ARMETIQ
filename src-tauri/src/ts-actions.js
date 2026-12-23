import { readFileSync } from "node:fs";
import { editsFromTsChanges } from "./code-edits.js";
import { codeFileRevision, reuseCodeEvidence, SymbolLookupError } from "./code-navigation.js";

const maxDiagnosticRequests = 20;
const external = (file) => /\/node_modules\/|\.d\.[cm]?ts$/.test(file);

// navto reports where a declaration starts, such as `export`; call hierarchy needs its name.
function namePosition(row) {
  const name = row.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const lines = readFileSync(row.file, "utf8").split(/\r\n|\r|\n/);
  const last = Math.min(lines.length, row.end?.line ?? row.start.line);
  for (let line = row.start.line - 1; line < last; line++) {
    const pattern = new RegExp(`(?<![\\w$])${name}(?![\\w$])`, "g");
    pattern.lastIndex = line === row.start.line - 1 ? row.start.offset - 1 : 0;
    const hit = pattern.exec(lines[line] ?? "");
    if (hit) return { line: line + 1, offset: hit.index + 1 };
  }
  return row.start;
}

async function located(nav, symbol, path, signal) {
  const row = await nav.locate(symbol, path, signal);
  nav.server.open(row.file);
  return { file: row.file, ...namePosition(row) };
}

// Rows use 1-based lines and columns. A caller is shown at its call site; a callee at its declaration.
export async function tsCalls(nav, symbol, path, direction, signal) {
  const at = await located(nav, symbol, path, signal);
  const item = await reuseCodeEvidence(() => {
    const revision = codeFileRevision(at.file);
    return revision && [nav.server, "callHierarchy", at.file, revision, at.line, at.offset];
  }, signal, async () => {
    const prepared = await nav.server.request("prepareCallHierarchy", at, signal);
    const selected = Array.isArray(prepared) ? prepared[0] : prepared;
    if (!selected) throw new SymbolLookupError(`${symbol} is not callable. Use code action=references.`);
    return selected;
  });
  const start = item.selectionSpan.start;
  const command = direction === "callers" ? "provideCallHierarchyIncomingCalls" : "provideCallHierarchyOutgoingCalls";
  const calls = await nav.server.request(command, { file: item.file, line: start.line, offset: start.offset }, signal);
  const rows = [];
  let skipped = 0;
  for (const call of calls ?? []) {
    const target = direction === "callers" ? call.from : call.to;
    if (!target?.file || external(target.file)) {
      skipped++;
      continue;
    }
    const position = direction === "callers" ? call.fromSpans?.[0]?.start ?? target.selectionSpan.start : target.selectionSpan.start;
    rows.push({
      name: target.containerName ? `${target.containerName}.${target.name}` : target.name,
      kind: target.kind, file: target.file, line: position.line, column: position.offset, calls: call.fromSpans?.length ?? 1,
    });
  }
  return { rows, external: skipped };
}

export async function tsImplementations(nav, symbol, path, signal) {
  const at = await located(nav, symbol, path, signal);
  const spans = await nav.server.request("implementation", at, signal);
  const rows = (spans ?? []).filter((span) => !external(span.file))
    .map(({ file, start }) => ({ file, line: start.line, column: start.offset }));
  return { rows, external: (spans?.length ?? 0) - rows.length };
}

export async function tsRename(nav, symbol, path, newName, signal) {
  const at = await located(nav, symbol, path, signal);
  const body = await nav.server.request("rename", { ...at, findInStrings: false, findInComments: false }, signal);
  if (!body?.info?.canRename) throw new SymbolLookupError(body?.info?.localizedErrorMessage || `${symbol} cannot be renamed.`);
  const changes = (body.locs ?? []).map(({ file, locs }) => ({
    fileName: file,
    textChanges: locs.map(({ start, end, prefixText = "", suffixText = "" }) => ({ start, end, newText: `${prefixText}${newName}${suffixText}` })),
  }));
  return { edits: editsFromTsChanges(changes) };
}

// Quick fixes for current errors, their fix-all variants, and organize imports.
export async function tsCodeActions(nav, path, signal) {
  const file = nav.file(path);
  nav.server.open(file);
  const args = { file, includeLinePosition: false };
  const [syntax, semantic] = await Promise.all([
    nav.server.request("syntacticDiagnosticsSync", args, signal),
    nav.server.request("semanticDiagnosticsSync", args, signal),
  ]);
  const found = new Map();
  const add = (title, kind, identity, edits) => {
    if (!title) return;
    const key = JSON.stringify([title, kind, identity]);
    if (!found.has(key)) found.set(key, { title, kind, edits });
  };
  for (const diagnostic of [...(syntax ?? []), ...(semantic ?? [])].slice(0, maxDiagnosticRequests)) {
    if (!diagnostic.start || !diagnostic.end || typeof diagnostic.code !== "number") continue;
    const fixes = await nav.server.request("getCodeFixes", {
      file, startLine: diagnostic.start.line, startOffset: diagnostic.start.offset,
      endLine: diagnostic.end.line, endOffset: diagnostic.end.offset, errorCodes: [diagnostic.code],
    }, signal).catch(() => []);
    for (const fix of fixes ?? []) {
      add(fix.description, "quickfix", fix.changes, async () => editsFromTsChanges(fix.changes));
      if (fix.fixId && fix.fixAllDescription) {
        add(fix.fixAllDescription, "source.fixAll", fix.fixId, async () => {
          const combined = await nav.server.request("getCombinedCodeFix", { scope: { type: "file", args: { file } }, fixId: fix.fixId }, signal);
          return editsFromTsChanges(combined?.changes);
        });
      }
    }
  }
  const imports = await nav.server.request("organizeImports", { scope: { type: "file", args: { file } } }, signal).catch(() => []);
  if ((imports ?? []).some(({ textChanges }) => textChanges?.length)) {
    add("Organize imports", "source.organizeImports", null, async () => editsFromTsChanges(imports));
  }
  return [...found.values()];
}
