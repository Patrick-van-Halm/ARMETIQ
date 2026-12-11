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

function jsImports(text: string) {
  const own =
    /^(?:import\s*(?=["'])|(?:[}\s]*from\b)|(?:import|export)\b.*?\bfrom\b)\s*(["'])([^"']+)\1/.exec(
      text,
    );
  const calls = [
    ...text.matchAll(
      /(?:^|[^\w$.])(?:import|require)\s*\(\s*(["'])([^"']+)\1/g,
    ),
  ];
  return [
    ...(own?.[2] ? [own[2]] : []),
    ...calls.flatMap((match) => (match[2] ? [match[2]] : [])),
  ];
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

function resolveRust(files: Set<string>, file: string, text: string) {
  const directory = parentPath(file);
  const isModuleRoot = /(?:^|\/)(?:lib|main|mod)\.rs$/.test(file);
  const moduleDir = isModuleRoot ? directory : file.slice(0, -3);
  const declaration = /^(?:pub(?:\([^)]*\))?\s+)?mod\s+(\w+)\s*;/.exec(
    text,
  )?.[1];
  const use =
    /^(?:pub(?:\([^)]*\))?\s+)?use\s+(crate::|(?:super::)+)((?:\w+::)*\w+)/.exec(
      text,
    );
  let base = moduleDir;
  let parts = declaration ? [declaration] : use?.[2]?.split("::");
  if (use?.[1] === "crate::") {
    base = directory;
    while (
      base &&
      !files.has(`${base}/lib.rs`) &&
      !files.has(`${base}/main.rs`)
    ) {
      base = parentPath(base);
    }
  } else if (use?.[1]) {
    const supers = use[1].split("::").length - 1;
    for (let i = 0; i < supers; i++) base = parentPath(base);
  }
  while (parts?.length) {
    const module = joinPath(base, parts.join("/"));
    if (!module) break;
    if (files.has(`${module}.rs`)) return `${module}.rs`;
    if (files.has(`${module}/mod.rs`)) return `${module}/mod.rs`;
    parts = parts.slice(0, -1);
  }
  return undefined;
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
  const imports: { source: string; target: string }[] = [];
  for (const { file, text } of scan.imports) {
    if (!files.has(file)) continue;
    const line = text.trim();
    if (line.startsWith("//") || line.startsWith("#")) continue;
    let targets: (string | undefined)[] = [];
    if (/\.[cm]?[jt]sx?$/.test(file)) {
      targets = jsImports(line).map((name) => {
        if (name.startsWith("./") || name.startsWith("../")) {
          return resolveJs(files, joinPath(parentPath(file), name));
        }
        if (srcAlias && name.startsWith("@/"))
          return resolveJs(files, joinPath("src", name.slice(2)));
        return undefined;
      });
    } else if (file.endsWith(".rs")) {
      targets = [resolveRust(files, file, line)];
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
  }
  return imports;
}
