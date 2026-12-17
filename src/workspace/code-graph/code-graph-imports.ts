type ImportHit = { file: string; line: number; text: string };

export type CodeRepoScan = {
  label: string;
  target: string;
  path: string;
  files: string[];
  imports: ImportHit[];
  relationships: { repo: number; kind: RelationshipKind }[];
  externalPackages: ExternalPackage[];
  truncated: boolean;
  error: string | null;
};

export type RelationshipKind =
  | "Submodule"
  | "Workspace"
  | "Npm"
  | "Cargo"
  | "Go"
  | "Python";

export type ExternalPackage = {
  ecosystem: Exclude<RelationshipKind, "Submodule" | "Workspace">;
  name: string;
  version: string | null;
  spec: string;
};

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

function parentPath(path: string) {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? "" : path.slice(0, slash);
}

function joinPath(base: string, path: string) {
  const parts: string[] = [];
  for (const part of [base, path].filter(Boolean).join("/").split("/")) {
    if (part === "..") {
      if (!parts.length) return undefined;
      parts.pop();
    } else if (part && part !== ".") {
      parts.push(part);
    }
  }
  return parts.join("/");
}

function resolveJs(files: Set<string>, base: string | undefined) {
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

type SourceLine = ImportHit & { code: string };

// Keep offsets aligned: code hides string contents and comments; text retains literals.
function sourceLines(hits: ImportHit[], rust: boolean): SourceLine[] {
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
      const append = (length: number, keepText: boolean, keepCode: boolean) => {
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
function statementWindow(lines: SourceLine[], index: number) {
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

function jsImports({ code, text, first }: ReturnType<typeof statementWindow>) {
  const imports: { name: string; typeOnly: boolean }[] = [];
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
      imports.push({ name, typeOnly: /^type(?:\s|\{)/.test(binding ?? "") });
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
    if (!literal || !name) continue;
    const rest = args.slice(literal[0].length);
    if (
      /^\s*\)/.test(rest) ||
      (call[1] === "import" && /^\s*,\s*[){]/.test(rest))
    ) {
      imports.push({ name, typeOnly: false });
    }
  }
  return imports;
}

function hasSrcAlias(imports: ImportHit[]) {
  // The Git scan includes the alias key and value, whether on one line or adjacent lines.
  const matches = new Map<number, string>();
  for (const hit of imports) {
    if (hit.file === "tsconfig.json") matches.set(hit.line, hit.text);
  }
  for (const [line, text] of matches) {
    const next = matches.get(line + 1) ?? "";
    if (/"@\/\*"\s*:\s*\[\s*"(?:\.\/)?src\/\*"/.test(text + next)) return true;
  }
  return false;
}

function rustUsePaths(tree: string) {
  const tokens = tree.match(/::|\w+|[^\s]/g) ?? [];
  const paths: string[][] = [];
  let index = 0;
  function readPath(prefix: string[], depth: number): boolean {
    if (depth > 16) return false;
    const path = [...prefix];
    for (;;) {
      const name = tokens[index++];
      if (name === "{") {
        while (tokens[index] !== "}") {
          if (!readPath(path, depth + 1)) return false;
          if (tokens[index] !== ",") break;
          index++;
        }
        return tokens[index++] === "}";
      }
      if (!name || (name !== "*" && !/^\w+$/.test(name))) return false;
      if (tokens[index] !== "::") {
        if (name !== "*" && name !== "self") path.push(name);
        if (tokens[index] === "as") {
          index++;
          if (!/^\w+$/.test(tokens[index++] ?? "")) return false;
        }
        paths.push(path);
        return true;
      }
      if (name === "*") return false;
      path.push(name);
      index++;
    }
  }
  return readPath([], 0) && index === tokens.length ? paths : [];
}

function rustModule(files: Set<string>, base: string, parts: string[]) {
  const path = joinPath(base, parts.join("/"));
  if (path === undefined) return undefined;
  return [path && `${path}.rs`, joinPath(path, "mod.rs")].find(
    (candidate) => candidate && files.has(candidate),
  );
}

function rustImports(
  files: Set<string>,
  file: string,
  { code, text, first }: ReturnType<typeof statementWindow>,
) {
  const directory = parentPath(file);
  const targets: (string | undefined)[] = [];
  const statement =
    /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:mod\s+(\w+)|use\s+([^;]+))\s*;/.exec(code);
  if (statement && statement[0].search(/\S/) < first) {
    const moduleDir = /(?:^|\/)(?:lib|main|mod)\.rs$/.test(file)
      ? directory
      : file.slice(0, -3);
    let crateRoot = directory;
    const crateFiles = () =>
      [joinPath(crateRoot, "lib.rs"), joinPath(crateRoot, "main.rs")].filter(
        (candidate) => candidate !== undefined && files.has(candidate),
      );
    while (crateRoot && !crateFiles().length) crateRoot = parentPath(crateRoot);
    if (statement[1])
      targets.push(rustModule(files, moduleDir, [statement[1]]));
    for (const [anchor, ...parts] of rustUsePaths(statement[2] ?? "")) {
      let base = crateRoot;
      if (anchor === "super") {
        if (moduleDir === crateRoot) continue;
        base = parentPath(moduleDir);
        while (parts[0] === "super" && base !== crateRoot) {
          parts.shift();
          base = parentPath(base);
        }
        if (parts[0] === "super") continue;
      } else if (anchor !== "crate") continue;
      while (parts.length) {
        const target = rustModule(files, base, parts);
        if (target) {
          targets.push(target);
          break;
        }
        parts.pop();
      }
      if (!parts.length && anchor === "super") {
        // A shared module may belong to both a library and a binary; don't guess.
        const roots = crateFiles();
        if (base !== crateRoot) targets.push(rustModule(files, base, []));
        else if (roots.length === 1) targets.push(roots[0]);
      }
    }
  }
  for (const call of code.matchAll(/\binclude_str\s*!\s*\(/g)) {
    if (call.index >= first) break;
    const prefix = code.slice(0, call.index).trimEnd();
    if (prefix.endsWith("::") && !/\b(?:std|core)::\s*$/.test(prefix)) continue;
    const literal =
      /^\s*(?:"([^"\\\r\n]+)"|r(#{0,16})"([^"\r\n]+)"\2)\s*,?\s*\)/.exec(
        text.slice(call.index + call[0].length),
      );
    const name = literal?.[1] ?? literal?.[3];
    if (
      !name ||
      name.startsWith("/") ||
      /[\\:]/.test(name) ||
      !/\.(?:[cm]?js|jsx)$/.test(name)
    )
      continue;
    const target = joinPath(directory, name);
    if (target && files.has(target)) targets.push(target);
  }
  return targets;
}

function pythonImports(text: string) {
  const from = /^from\s+([.\w]+)\s+import\s+(.+)/.exec(text);
  const imports = from?.[2] ?? /^import\s+(.+)/.exec(text)?.[1];
  const parent = from?.[1];
  return (
    imports
      ?.replace(/^\(/, "")
      .split(",")
      .flatMap((item) => {
        const name = /^[.\w*]+/.exec(item.trim())?.[0];
        if (!name) return [];
        if (!parent || name === "*") return [[parent ?? name]];
        const separator = parent.endsWith(".") ? "" : ".";
        return [[parent + separator + name, parent]];
      }) ?? []
  );
}

function resolvePython(files: Set<string>, file: string, name: string) {
  const relative = /^\.+/.exec(name)?.[0].length ?? 0;
  let base = relative ? parentPath(file) : "";
  for (let i = 1; i < relative; i++) {
    if (!base) return undefined;
    base = parentPath(base);
  }
  const module = joinPath(base, name.slice(relative).replaceAll(".", "/"));
  const candidates = [module];
  if (!relative && module) candidates.push(`src/${module}`);
  for (const path of candidates) {
    if (path === undefined) continue;
    if (path && files.has(`${path}.py`)) return `${path}.py`;
    const initializer = path ? `${path}/__init__.py` : "__init__.py";
    if (files.has(initializer)) return initializer;
  }
  return undefined;
}

function goPackages(files: Set<string>) {
  const folders = new Map<string, string>();
  for (const file of files) {
    if (!file.endsWith(".go") || file.endsWith("_test.go")) continue;
    const directory = parentPath(file);
    if (!folders.has(directory)) folders.set(directory, file);
  }
  return folders;
}

function goModules(imports: ImportHit[]) {
  const modules = new Map<string, string>();
  for (const { file, text } of imports) {
    if (file !== "go.mod" && !file.endsWith("/go.mod")) continue;
    const module = /^module\s+"?([^"\s]+)/.exec(text.trim())?.[1];
    if (module) modules.set(module, parentPath(file));
  }
  return modules;
}

function resolveGo(
  folders: Map<string, string>,
  modules: Map<string, string>,
  text: string,
  label: string,
) {
  const name = /^(?:import\s+)?(?:[\w.]+\s+)?"([^"]+)"\s*(?:\/\/.*)?$/.exec(
    text,
  )?.[1];
  if (!name) return undefined;
  if (modules.size) {
    for (let prefix = name; prefix; ) {
      const root = modules.get(prefix);
      if (root !== undefined) {
        const path = joinPath(root, name.slice(prefix.length));
        return path === undefined ? undefined : folders.get(path);
      }
      prefix = parentPath(prefix);
    }
    return undefined;
  }
  // With no module manifest, a package path can still match a repository folder suffix.
  for (let suffix = name; suffix; ) {
    const found = folders.get(suffix);
    if (found) return found;
    if (suffix === label) return folders.get("");
    const slash = suffix.indexOf("/");
    if (slash < 0) break;
    suffix = suffix.slice(slash + 1);
  }
  return undefined;
}

export function codeImports(scan: CodeRepoScan, files: Set<string>) {
  const srcAlias = hasSrcAlias(scan.imports);
  const go = goPackages(files);
  const modules = goModules(scan.imports);
  const imports: { source: string; target: string; typeOnly?: true }[] = [];
  const hitsByFile = new Map<string, Map<number, ImportHit>>();
  for (const hit of scan.imports) {
    if (!files.has(hit.file)) continue;
    let rows = hitsByFile.get(hit.file);
    if (!rows) {
      rows = new Map();
      hitsByFile.set(hit.file, rows);
    }
    rows.set(hit.line, hit);
  }
  for (const [file, hits] of hitsByFile) {
    const js = /\.[cm]?[jt]sx?$/.test(file);
    const rust = file.endsWith(".rs");
    const rows = [...hits.values()].sort((a, b) => a.line - b.line);
    const syntax = js || rust ? sourceLines(rows, rust) : [];
    const runtime = new Set<string>();
    const start = imports.length;
    rows.forEach(({ text }, index) => {
      const line = text.trim();
      if (
        js &&
        /\b(?:import|export|require)\b/.test(syntax[index]?.code ?? "")
      ) {
        const targets = new Map<string, boolean>();
        for (const { name, typeOnly } of jsImports(
          statementWindow(syntax, index),
        )) {
          let path: string | undefined;
          if (name.startsWith("./") || name.startsWith("../")) {
            path = joinPath(parentPath(file), name);
          } else if (srcAlias && name.startsWith("@/")) {
            path = joinPath("src", name.slice(2));
          }
          const target = resolveJs(files, path);
          if (target && target !== file) {
            targets.set(target, typeOnly && targets.get(target) !== false);
          }
        }
        for (const [target, typeOnly] of targets) {
          if (!typeOnly) runtime.add(target);
          imports.push(
            typeOnly
              ? { source: file, target, typeOnly: true }
              : { source: file, target },
          );
        }
        return;
      }
      let targets: (string | undefined)[] = [];
      if (
        rust &&
        /\b(?:mod|use|include_str)\b/.test(syntax[index]?.code ?? "")
      ) {
        targets = rustImports(files, file, statementWindow(syntax, index));
      } else if (file.endsWith(".py")) {
        // A from-import names a submodule when present, otherwise the containing module.
        targets = pythonImports(line).map(
          ([name, fallback]) =>
            (name ? resolvePython(files, file, name) : undefined) ??
            (fallback ? resolvePython(files, file, fallback) : undefined),
        );
      } else if (file.endsWith(".go")) {
        targets = [resolveGo(go, modules, line, scan.label)];
      }
      for (const target of new Set(targets)) {
        if (target && target !== file) imports.push({ source: file, target });
      }
    });
    for (let index = start; index < imports.length; index++) {
      const edge = imports[index];
      if (edge?.typeOnly && runtime.has(edge.target)) delete edge.typeOnly;
    }
  }
  return imports;
}
