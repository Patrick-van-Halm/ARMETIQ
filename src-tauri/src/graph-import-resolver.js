import { parentPath, joinPath, rustImports, pythonImports, resolvePython, goPackages, goModules, resolveGo, goImportName } from "./graph-import-languages.js";
import { pythonImportMask } from "./graph-import-lexical.js";
import { localImportScanner, resolveLocalImport } from "./graph-import-local.js";

const jsExtensions = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
];

function resolveJs(files, base) {
  if (!base) return undefined;
  if (files.has(base)) return base;
  // TypeScript source can be imported with the emitted JavaScript extension.
  const emitted = /\.(?:js|jsx|mjs|cjs)$/.exec(base)?.[0];
  const stem = emitted ? base.slice(0, -emitted.length) : base;
  return [
    ...jsExtensions.map((ext) => stem + ext),
    ...jsExtensions.map((ext) => `${base}/index${ext}`),
  ].find((candidate) => files.has(candidate));
}

// Keep offsets aligned: code hides string contents and comments; text retains literals.
function sourceLines(hits, rust) {
  let block = 0;
  let end = "";
  let raw = false;
  return hits.map((hit) => {
    const { text } = hit;
    let clean = "";
    let code = "";
    for (let index = 0; index < text.length; ) {
      const char = text.charAt(index);
      const pair = text.slice(index, index + 2);
      const append = (length, keepText, keepCode) => {
        const part = text.slice(index, index + length);
        clean += keepText ? part : " ".repeat(part.length);
        code += keepCode ? part : " ".repeat(part.length);
        index += length;
      };
      if (end) {
        if (text.startsWith(end, index)) {
          append(end.length, true, !raw && end !== "`");
          end = "";
        } else {
          append(!raw && char === "\\" ? 2 : 1, true, false);
        }
      } else if (block || pair === "/*") {
        if (pair === "/*" && (rust || !block)) block++;
        if (pair === "*/") block--;
        append(pair === "/*" || pair === "*/" ? 2 : 1, false, false);
      } else if (pair === "//") {
        append(text.length - index, false, false);
      } else if (char === '"' || (!rust && (char === "'" || char === "`"))) {
        const hashes = rust
          ? /\b(?:br|cr|r)(#*)$/.exec(text.slice(0, index))?.[1]
          : undefined;
        raw = hashes !== undefined;
        end = char + (hashes ?? "");
        append(1, true, !raw && char !== "`");
      } else {
        const rustChar =
          rust && char === "'"
            ? /^'(?:\\.|[^'\\])'/.exec(text.slice(index))?.[0]
            : undefined;
        append(rustChar?.length ?? 1, true, !rustChar);
      }
    }
    if (!rust && end !== "`" && !text.endsWith("\\")) end = "";
    return { ...hit, text: clean, code };
  });
}

// The native scan requests eight trailing lines for an open statement/call.
function statementWindow(lines, index) {
  const rows = [];
  const start = lines[index]?.line ?? 0;
  for (let offset = 0; offset <= 8; offset++) {
    const row = lines[index + offset];
    if (row?.line !== start + offset) break;
    rows.push(row);
  }
  // Long named imports can outlive the context window. Git also returns
  // the closing "from" line independently, even across a gap in the hits.
  if (/^\s*(import|export)\s+(type\s*)?\{[^}]*$/.test(rows[0]?.code ?? "")) {
    for (let cursor = index + rows.length; cursor < lines.length; cursor++) {
      const row = lines[cursor];
      if (!row || rows.some((part) => part.code.includes("}"))) break;
      if (/^\s*}\s*from\b/.test(row.code)) {
        rows.push(row);
        break;
      }
      if (!/^\s*(?:[\w$]+(?:\s+[\w$]+)*,?\s*)?$/.test(row.code)) break;
    }
  }
  return {
    code: rows.map((row) => row.code).join("\n"),
    text: rows.map((row) => row.text).join("\n"),
    first: rows[0]?.code.length ?? 0,
  };
}

const quotedPath = /^\s*(["'])([^"'\\\r\n]+)\1/;

function jsImports({ code, text, first }) {
  const imports = [];
  const declaration =
    /^\s*(import|export)\b([\w${}*,\s]+?)\bfrom\s*(?=["'])/.exec(code);
  const binding = declaration?.[2]?.trim();
  const isExport = declaration?.[1] === "export";
  const sideEffect = /^\s*import\s*(?=["'])/.exec(code);
  const own =
    binding && (!isExport || /^(?:type\s*)?[{*]/.test(binding))
      ? declaration
      : sideEffect;
  if (own && own[0].search(/\S/) < first) {
    const name = quotedPath.exec(text.slice(own[0].length))?.[2];
    if (name)
      imports.push({ name, column: own[0].search(/\S/) + 1, kind: isExport ? "re-export" : "import", typeOnly: /^type(?:\s|\{)/.test(binding ?? "") });
  }
  for (const call of code.matchAll(/\b(import|require)\s*\(/g)) {
    if (call.index >= first) break;
    if (
      code[call.index - 1] === "$" ||
      code.slice(0, call.index).trimEnd().endsWith(".")
    )
      continue;
    const args = text.slice(call.index + call[0].length);
    const literal = quotedPath.exec(args);
    const name = literal?.[2];
    const rest = literal ? args.slice(literal[0].length) : "";
    const kind = call[1] === "import" ? "dynamic import" : "require";
    const isLiteral = name && (/^\s*\)/.test(rest) || (kind === "dynamic import" && /^\s*,\s*[){]/.test(rest)));
    imports.push({ name: isLiteral ? name : undefined, column: call.index + 1, kind, typeOnly: false });
  }
  return imports;
}

function hasSrcAlias(imports) {
  // The Git scan includes the alias key and value, whether on one line or adjacent lines.
  const matches = new Map();
  for (const hit of imports) {
    if (hit.file === "tsconfig.json") matches.set(hit.line, hit.text);
  }
  for (const [line, text] of matches) {
    const next = matches.get(line + 1) ?? "";
    if (/"@\/\*"\s*:\s*\[\s*"(?:\.\/)?src\/\*"/.test(text + next)) return true;
  }
  return false;
}

function jsPath(file, name, srcAlias) {
  if (name?.startsWith("./") || name?.startsWith("../"))
    return joinPath(parentPath(file), name);
  if (srcAlias && name?.startsWith("@/"))
    return joinPath("src", name.slice(2));
  return undefined;
}

function sourceObservations(files, file, rows, { srcAlias, go, modules, label, fileOnly }) {
  const js = /\.[cm]?[jt]sx?$/.test(file);
  const rust = file.endsWith(".rs");
  const syntax = js || rust ? sourceLines(rows, rust) : [];
  const observations = [];
  let goBlock = false;
  rows.forEach(({ text, line, local }, index) => {
    const trimmed = text.trim();
    const window = () => statementWindow(syntax, index);
    const add = ({ target, column = 1, kind, typeOnly = false, reason = "No eligible file resolved" }) =>
      observations.push({ source: file, target, line, column, kind, typeOnly, reason });
    if (local) {
      for (const candidate of local) add(resolveLocalImport(files, file, candidate));
    } else if (js && /\b(?:import|export|require)\b/.test(syntax[index]?.code ?? "")) {
      for (const { name, kind, column, typeOnly } of jsImports(window())) {
        const path = jsPath(file, name, srcAlias);
        const reason = !name ? "Nonliteral or unsupported expression" : "No eligible file resolved";
        add({ target: resolveJs(files, path), kind, column, typeOnly, reason });
      }
    } else if (rust && /\b(?:mod|use|include_str)\b/.test(syntax[index]?.code ?? "")) {
      for (const observation of rustImports(files, file, window())) add(observation);
    } else if (/\.pyi?$/.test(file)) {
      for (const [name, fallback] of pythonImports(trimmed)) {
        const target = resolvePython(files, file, name) ??
          (fallback && resolvePython(files, file, fallback));
        add({ target, column: text.search(/\S/) + 1, kind: "import" });
      }
    } else if (file.endsWith(".go")) {
      if (/^import\s*\(/.test(trimmed)) goBlock = true;
      else if (trimmed.startsWith(")")) goBlock = false;
      else if ((!fileOnly || goBlock || /^import\s+/.test(trimmed)) && goImportName(trimmed)) {
        // The UI's representative Go file is a package visualization, not a file import.
        const target = fileOnly ? undefined : resolveGo(go, modules, trimmed, label);
        add({ target, column: text.search(/\S/) + 1, kind: "Go import", reason: "Package import; no file identity" });
      }
    }
  });
  return observations;
}

function nativeLocalHits(file, rows) {
  const scan = localImportScanner(file);
  const python = pythonImportMask(file);
  if (!scan && !python) return rows;
  const hits = [];
  let previous = 0;
  for (const hit of rows) {
    // Native grep truncates at 600 characters. A dropped delimiter can make
    // later candidate lines ambiguous, so do not scan past a possibly cut row.
    if (hit.text.length >= 600) break;
    // Missing rows contain no native boundary markers. A blank lets physical
    // next-line state expire, without closing multiline strings or comments.
    if (hit.line > previous + 1) {
      if (python) python("");
      else scan("", 600);
    }
    previous = hit.line;
    if (python) hits.push({ ...hit, text: python(hit.text).code });
    else {
      const local = scan(hit.text, 600);
      if (local.length) hits.push({ ...hit, local });
    }
  }
  return hits;
}

export function resolveImportHits(files, hits, { label = "", fileOnly = false, nativeSparse = false } = {}) {
  const config = {
    srcAlias: hasSrcAlias(hits),
    go: fileOnly ? null : goPackages(files),
    modules: fileOnly ? null : goModules(hits),
    label,
    fileOnly,
  };
  const hitsByFile = new Map();
  for (const hit of hits) {
    if (!files.has(hit.file)) continue;
    if (!hitsByFile.has(hit.file)) hitsByFile.set(hit.file, new Map());
    hitsByFile.get(hit.file).set(hit.line, hit);
  }
  return [...hitsByFile].flatMap(([file, hits]) => {
    const rows = [...hits.values()].sort((a, b) => a.line - b.line);
    return sourceObservations(files, file, nativeSparse ? nativeLocalHits(file, rows) : rows, config);
  });
}

export function uiImportEdges(scan, files) {
  const byLine = new Map();
  const runtime = new Map();
  for (const { source, target, line, typeOnly } of resolveImportHits(files, scan.imports, { label: scan.label, nativeSparse: true })) {
    if (!target || target === source) continue;
    const edge = JSON.stringify([source, target]);
    if (!typeOnly) runtime.set(edge, true);
    const key = JSON.stringify([source, line, target]);
    if (!byLine.has(key)) byLine.set(key, { source, target, typeOnly, edge });
  }
  return [...byLine.values()].map(({ source, target, typeOnly, edge }) =>
    typeOnly && !runtime.has(edge) ? { source, target, typeOnly: true } : { source, target });
}
