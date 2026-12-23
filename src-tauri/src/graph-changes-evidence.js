import { basename } from "node:path";
import { isAffectedTestFile, testNameMatcher } from "./affected-tests.js";
import { snapshotDeclarations } from "./graph-changes-declarations.js";
import { languageFor } from "./lsp-servers.js";
import { parseContractSource } from "./stack-contracts.js";

let parser;
const symbolName = /^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u;

function namedDeclaration(ts, node) {
  return ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isMethodDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node) || ts.isVariableDeclaration(node) ||
    ts.isEnumDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) ||
    ts.isModuleDeclaration(node) || ts.isPropertyDeclaration(node);
}

async function typescriptSymbols(path, text, touched) {
  // Use only ARMETIQ's own parser if present, never load or invoke checkout tooling.
  parser ??= import("typescript").then((module) => module.default, () => null);
  const ts = await parser;
  if (!ts) return undefined;
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false);
  const line = (position) => source.getLineAndCharacterOfPosition(position).line + 1;
  const rows = new Map();
  const pending = [[source, ""]];
  while (pending.length) {
    const [node, parent] = pending.pop();
    const start = line(node.getStart(source));
    const end = line(Math.max(node.getStart(source), node.getEnd() - 1));
    if (!touched(start, end)) continue;
    const short = node.name && ts.isIdentifier(node.name) && namedDeclaration(ts, node) && symbolName.test(node.name.text) ? node.name.text : "";
    const name = short ? `${parent}${short}` : "";
    if (name) rows.set(`${start}:${name}`, { name, line: start, basis: "syntax range" });
    ts.forEachChild(node, (child) => { pending.push([child, name ? `${name}.` : parent]); });
  }
  return { rows: [...rows.values()], partial: Boolean(source.parseDiagnostics?.length) };
}

export async function changedSymbols(path, text, ranges, live) {
  if (!ranges.length) return { rows: [], reason: "no changed line range" };
  const language = languageFor(path);
  if (!language) return { rows: [], reason: "unsupported snapshot language" };
  // Hunk ranges are disjoint and ordered on each side of the diff.
  const touched = (from, to) => {
    let first = 0;
    let last = ranges.length;
    while (first < last) {
      const middle = Math.floor((first + last) / 2);
      if (ranges[middle][1] < from) first = middle + 1;
      else last = middle;
    }
    return first < ranges.length && ranges[first][0] <= to;
  };
  const exact = live ? await live(path, text, touched) : undefined;
  if (exact?.rows?.length) return { rows: exact.rows, reason: exact.partial ? "partial LSP symbol coverage (declaration locations or scan limit)" : undefined };
  const parsed = language === "typescript" ? await typescriptSymbols(path, text, touched) : undefined;
  if (parsed?.rows.length) return { rows: parsed.rows, reason: parsed.partial ? "partial TypeScript symbol coverage (syntax errors)" : undefined };
  const fallback = snapshotDeclarations(language, text, touched);
  const liveLimit = exact?.reason ? `${exact.reason}; ` : "";
  if (!fallback) return { rows: [], reason: `${liveLimit}snapshot symbols unsupported for ${language}` };
  const basis = fallback.rows.length ? "partial symbol coverage (declaration-line hints only)" : "no enclosing symbol available (fallback checks declaration lines only)";
  return { rows: fallback.rows, reason: `${liveLimit}${basis}${fallback.partial ? "; declaration cap reached" : ""}` };
}

export function locatedContracts(project, path, text) {
  return parseContractSource(project, path, text).map((row) => ({
    line: row.line,
    identity: `${row.kind} ${row.role} ${row.kind === "http" ? `${row.method} ${row.path}` : row.name}`,
  }));
}

export function suggestedTestFiles(path, files, known) {
  const match = testNameMatcher([path]);
  if (!match) return [];
  return files.filter((file) => !known.has(file) && match(basename(file)));
}

export { isAffectedTestFile };
