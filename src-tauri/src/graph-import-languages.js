export function parentPath(path) {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? "" : path.slice(0, slash);
}

export function joinPath(base, path) {
  const parts = [];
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

function rustUsePaths(tree) {
  const tokens = tree.match(/::|\w+|[^\s]/g) ?? [];
  const paths = [];
  let index = 0;
  function readPath(prefix, depth) {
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

function rustModule(files, base, parts) {
  const path = joinPath(base, parts.join("/"));
  if (path === undefined) return undefined;
  return [path && `${path}.rs`, joinPath(path, "mod.rs")].find(
    (candidate) => candidate && files.has(candidate),
  );
}

export function rustImports(
  files,
  file,
  { code, text, first },
) {
  const directory = parentPath(file);
  const targets = [];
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
      targets.push({ target: rustModule(files, moduleDir, [statement[1]]), column: statement[0].search(/\S/) + 1, kind: "module declaration" });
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
          targets.push({ target, column: statement[0].search(/\S/) + 1, kind: "use" });
          break;
        }
        parts.pop();
      }
      if (!parts.length && anchor === "super") {
        // A shared module may belong to both a library and a binary; don't guess.
        const roots = crateFiles();
        targets.push({ target: base !== crateRoot ? rustModule(files, base, []) : roots.length === 1 ? roots[0] : undefined, column: statement[0].search(/\S/) + 1, kind: "use" });
      } else if (!parts.length) {
        targets.push({ column: statement[0].search(/\S/) + 1, kind: "use" });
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
    targets.push({ target: target && files.has(target) ? target : undefined, column: call.index + 1, kind: "include_str!" });
  }
  return targets;
}

export function pythonImports(text) {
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

export function resolvePython(files, file, name) {
  const relative = /^\.+/.exec(name)?.[0].length ?? 0;
  let base = relative ? parentPath(file) : "";
  for (let i = 1; i < relative; i++) {
    if (!base) return undefined;
    base = parentPath(base);
  }
  const module = joinPath(base, name.slice(relative).replaceAll(".", "/"));
  const candidates = [module];
  if (!relative && module) candidates.push(`src/${module}`);
  // Stubs can refer to other stubs, but a stub alone is not a runtime import target.
  const extensions = file.endsWith(".pyi") ? [".pyi", ".py"] : [".py"];
  for (const path of candidates) {
    if (path === undefined) continue;
    for (const extension of extensions) {
      if (path && files.has(path + extension)) return path + extension;
      const initializer = `${path ? `${path}/` : ""}__init__${extension}`;
      if (files.has(initializer)) return initializer;
    }
  }
  return undefined;
}

export function goPackages(files) {
  const folders = new Map();
  for (const file of files) {
    if (!file.endsWith(".go") || file.endsWith("_test.go")) continue;
    const directory = parentPath(file);
    if (!folders.has(directory)) folders.set(directory, file);
  }
  return folders;
}

export function goModules(imports) {
  const modules = new Map();
  for (const { file, text } of imports) {
    if (file !== "go.mod" && !file.endsWith("/go.mod")) continue;
    const module = /^module\s+"?([^"\s]+)/.exec(text.trim())?.[1];
    if (module) modules.set(module, parentPath(file));
  }
  return modules;
}

export function resolveGo(
  folders,
  modules,
  text,
  label,
) {
  const name = goImportName(text);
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
export function goImportName(text) {
  return /^(?:import\s+)?(?:[\w.]+\s+)?"([^"]+)"\s*(?:\/\/.*)?$/.exec(text)?.[1];
}
