import { importMask } from "./graph-import-lexical.js";
import { joinPath, parentPath } from "./graph-import-languages.js";

const quoted = String.raw`("[^"\\\r\n]+"|'[^'\\\r\n]+')`;
const literal = (before, after) => new RegExp(`^${before}${quoted}${after}`);
const call = (name, trailing = String.raw`\s*\)`) => literal(`${name}\\s*\\(\\s*`, trailing);
const cFamily = { line: ["//"], block: ["/*", "*/"], rawCpp: true };
const hash = { line: ["#"], quotedLines: true };
const heredoc = /^(?:<<<|<<[-~]?)\s*['"]?([A-Za-z_]\w*)['"]?/;
const include = {
  starts: /^\s*#\s*include\b/g, kind: "include",
  read: /^\s*#\s*include\s*"([^"\\]+)"\s*$/, bare: true,
  reason: "System or computed include; no checkout file identity",
};

// Only rules with a file identity independent of package, build, and server configuration.
// A recognized but unsupported form is retained at its source location, without a target.
const profiles = [
  [/\.(?:c|h|cc|cpp|cxx|hh|hpp|hxx|hlsl|hlsli)$/i, { ...cFamily, splice: true }, [include]],
  [/\.(?:svh?|vh?)$/i, cFamily, [{
    starts: /^\s*`include\b/g, kind: "include", reason: "Compiler include paths determine the file",
  }]],
  [/\.(?:erl|hrl)$/i, { line: ["%"] }, [{
    starts: /^\s*-include(?:_lib)?\s*\(/g, kind: "include", reason: "Compiler or application include paths determine the file",
  }]],
  [/\.dart$/i, { ...cFamily, triple: true, nestedBlock: true }, [{
    starts: /^\s*(?:import|export|part(?!\s+of\b))\b/g, kind: "Dart directive",
    read: literal(String.raw`\s*(?:import|export|part)\s+`, String.raw`\s*(?:(?:deferred\s+)?as\s+\w+\s*)?(?:(?:show|hide)\s+[\w,\s]+)?;`),
    reason: "Conditional, package, or unsupported Dart URI",
  }]],
  [/\.sol$/i, cFamily, [{
    starts: /^\s*import\b/g, kind: "Solidity import", mode: "dot",
    read: literal(String.raw`\s*import\s+(?:(?:\{[^{}]+\}|\*)(?:\s+as\s+\w+)?\s+from\s+)?`, String.raw`\s*(?:as\s+\w+\s*)?;`),
  }]],
  [/\.(?:zig|zon)$/i, { line: ["//", "\\\\"] }, [{
    starts: /@import\s*\(/g, kind: "@import", mode: "zig",
    read: call("@import"), reason: "Named or computed Zig module; no file identity",
  }, {
    starts: /@embedFile\s*\(/g, kind: "@embedFile", read: call("@embedFile"),
  }]],
  [/\.scss$/i, cFamily, [{
    starts: /^\s*@(?:use|forward|import)\b/g, kind: "Sass directive", mode: "sass",
    read: literal(String.raw`\s*@(?:use|forward|import)\s+`, String.raw`\s*(?:(?:as|with|show|hide)\b[^;]*)?;`),
  }]],
  [/\.(?:css|scss)$/i, { block: cFamily.block }, [{
    starts: /^\s*@import\b/g, kind: "CSS import",
    read: /^\s*@import\s+(?:url\(\s*("[^"\\]+"|'[^'\\]+'|[^)(\s'"\\]+)\s*\)|("[^"\\]+"|'[^'\\]+'))\s*(?:[\w][\w\s().:/-]*)?;/,
    reason: "External or unsupported CSS URL",
  }]],
  [/(?:\.(?:rb|rake|gemspec)|(?:^|\/)(?:gemfile|rakefile))$/i, { ...hash, heredoc, lineBlock: [/^=begin(?:\s|$)/, /^=end(?:\s|$)/] }, [{
    starts: /^\s*require(?:_relative)?(?=\s|\()/g, kind: "Ruby require", mode: "ruby",
    read: new RegExp(`^\\s*require_relative(?:\\s*\\(\\s*${quoted}\\s*\\)|\\s+${quoted}\\s*$)`),
    reason: "Load-path or computed Ruby require",
  }]],
  [/\.(?:php|phtml)$/i, { ...cFamily, line: ["//", "#"], quotedLines: true, heredoc, php: true }, [{
    starts: /^\s*(?:require|include)(?:_once)?\b/g, kind: "PHP include",
    read: literal(String.raw`\s*(?:require|include)(?:_once)?\s*(?:\(\s*)?__DIR__\s*\.\s*`, String.raw`\s*\)?\s*;`),
    mode: "anchored", reason: "Only literal __DIR__-relative PHP includes are supported",
  }]],
  [/\.nix$/i, { line: ["#"], block: cFamily.block, quotedLines: true, doubleSingle: true }, [{
    starts: /(?<![\w./-])import\s+/g, kind: "Nix import", mode: "nix", bare: true,
    read: /^import\s+(\.\.?\/[\w./+-]+)(?=$|[\s;)}\]])/,
  }]],
  [/\.nf$/i, { ...cFamily, triple: true }, [{
    starts: /^\s*include\s*\{/g, kind: "Nextflow include", mode: "nextflow",
    read: literal(String.raw`\s*include\s*\{[^{}]*\}\s*from\s*`, String.raw`\s*;?\s*$`),
  }]],
  [/\.gd$/i, { ...hash, triple: true }, [{
    starts: /(?<![\w.])(?:preload|load)\s*\(/g, kind: "Godot resource load", mode: "godot",
    read: call("(?:preload|load)"), reason: "Only literal res:// paths with a checkout project.godot are supported",
  }, {
    starts: /^\s*extends\b/g, kind: "Godot extends", mode: "godot",
    read: literal(String.raw`\s*extends\s+`, String.raw`\s*$`),
    reason: "Named class or unsupported Godot resource path",
  }]],
  [/\.qml$/i, cFamily, [{
    starts: /^\s*import\b/g, kind: "QML import",
    read: literal(String.raw`\s*import\s+`, String.raw`\s+as\s+\w+\s*;?\s*$`), mode: "qml",
    reason: "Only local JavaScript file imports are supported; QML modules/directories have no file identity",
  }]],
  [/\.luau$/i, { line: ["--"], lua: true, backtick: true }, [{
    starts: /(?<![\w.:])require(?=\s|\()/g, kind: "Luau require", mode: "luau",
    read: new RegExp(`^require(?:\\s*\\(\\s*${quoted}\\s*\\)|\\s+${quoted}\\s*(?:$|;))`),
    reason: "Only relative Luau script requires are supported",
  }]],
  [/\.jl$/i, { ...hash, block: ["#=", "=#"], nestedBlock: true, triple: true, backtick: true }, [{
    starts: /(?<![\w.])include\s*\(/g, kind: "Julia include", read: call("include"),
  }, {
    starts: /^\s*(?:import|using)\b/g, kind: "Julia module", reason: "Module import; no file identity",
  }]],
  [/\.cr$/i, { ...hash, heredoc }, [{
    starts: /^\s*require\b/g, kind: "Crystal require", mode: "crystal",
    read: literal(String.raw`\s*require\s+`, String.raw`\s*$`),
  }]],
  [/\.(?:exs?)$/i, { ...hash, triple: true }, [{
    starts: /(?<![\w.])Code\.(?:require_file|eval_file)\s*\(/g, kind: "Elixir file load",
    read: call("Code\\.(?:require_file|eval_file)", String.raw`\s*,\s*__DIR__\s*\)`),
    reason: "Only literal __DIR__-relative Elixir file loads are supported",
  }]],
  [/\.(?:ps1|psm1|psd1)$/i, { ...hash, block: ["<#", "#>"], hereString: true }, [{
    starts: /^\s*(?:\.\s+|Import-Module\b)/gi, kind: "PowerShell script load", bare: true, mode: "powershell",
    read: /^\s*(?:\.\s+|Import-Module\s+(?:-Name\s+)?)"(?:\$PSScriptRoot|\$\{PSScriptRoot\})([/\\][^"`$]+)"(?=\s|;|$)/i,
    reason: "Only literal $PSScriptRoot-relative PowerShell loads are supported",
  }]],
  [/(?:\.(?:bash|sh)|(?:^|\/)\.(?:bashrc|bash_profile|bash_login))$/i, { ...hash, backtick: true, heredoc }, [{
    starts: /^\s*(?:source\b|\.\s+)/g, kind: "shell source", bare: true, mode: "anchored",
    read: /^\s*(?:source|\.)\s+"\$\(dirname\s+(?:--\s+)?"\$\{BASH_SOURCE\[0\]\}"\)(\/[^"\\`$]+)"(?=\s|;|$)/,
    reason: "Runtime working directory, PATH, or computed shell source",
  }]],
];

function importProfiles(file) {
  return profiles.filter(([extensions]) => extensions.test(file));
}

export const localImportSource = (file) => profiles.some(([extensions]) => extensions.test(file));

const genericReason = "Nonliteral, external, or unsupported path";

export function localImportScanner(file) {
  const matching = importProfiles(file);
  if (!matching.length) return undefined;
  const mask = importMask(matching[0][1]);
  const rules = matching.flatMap(([, , rules]) => rules);
  return (raw, maxLine) => {
    const { code, text } = mask(raw);
    const imports = new Map();
    for (const { starts, read, kind, bare, mode, reason = genericReason } of rules) {
      for (const match of code.matchAll(starts)) {
        const column = match.index + match[0].search(/\S/) + 1;
        const captured = raw.length <= maxLine
          ? read?.exec(text.slice(match.index))?.slice(1).find(Boolean)
          : undefined;
        const literal = bare || !captured || !/^["']/.test(captured) ? captured : captured.slice(1, -1);
        const normalized = mode === "powershell" ? literal?.replaceAll("\\", "/") : literal;
        const name = normalized && !/[\\\0$]|#\{/.test(normalized) ? normalized : undefined;
        const resolvedMode = mode === "sass" && /^\s*@import\b/.test(match[0]) ? "sassImport" : mode;
        const prev = imports.get(column);
        if (!prev || (!prev.name && name)) imports.set(column, {
          name, mode: resolvedMode, column, kind,
          reason: raw.length > maxLine ? "Import line exceeds the static scan limit" : reason,
        });
        if (column > maxLine) break;
      }
    }
    return [...imports.values()];
  };
}

function candidatesFor(base, mode) {
  if (mode === "nextflow" && !base.endsWith(".nf")) return [`${base}.nf`, `${base}/main.nf`];
  if (mode === "ruby" && !/\.(?:rb|so|bundle)$/.test(base)) return [`${base}.rb`];
  if (mode === "crystal" && !base.endsWith(".cr")) return [`${base}.cr`, `${base}/${base.split("/").at(-1)}.cr`];
  if (mode === "nix") return [base, `${base}/default.nix`];
  if (mode === "luau") return [".luau", ".lua"].flatMap((ext) => [base + ext, `${base}/init${ext}`]);
  if (!["sass", "sassImport"].includes(mode) || base.endsWith(".css")) return [base];
  const dir = parentPath(base);
  const leaf = base.slice(dir ? dir.length + 1 : 0);
  const partial = `${dir ? `${dir}/` : ""}_${leaf}`;
  const candidates = /\.(?:scss|sass)$/.test(base) ? [base, partial] :
    [".scss", ".sass", ".css"].flatMap((ext) => [base + ext, partial + ext, `${base}/index${ext}`, `${base}/_index${ext}`]);
  if (mode === "sassImport") {
    const importOnly = candidates.filter((path) => /\.(?:scss|sass)$/.test(path) && !/\.import\.(?:scss|sass)$/.test(path));
    candidates.push(...importOnly.map((path) => path.replace(/\.(scss|sass)$/, ".import.$1")));
  }
  return candidates;
}

function projectFolder(files, file, marker) {
  for (let folder = parentPath(file); ; folder = parentPath(folder)) {
    if (files.has(joinPath(folder, marker))) return folder;
    if (!folder) return undefined;
  }
}

function importBase(files, file, name, mode) {
  let directory = parentPath(file);
  if (mode === "godot") {
    if (!name.startsWith("res://")) return undefined;
    directory = projectFolder(files, file, "project.godot");
    if (directory === undefined) return undefined;
    name = name.slice(6);
  } else if (mode === "anchored" || mode === "powershell") {
    if (!name.startsWith("/")) return undefined;
    name = name.slice(1);
  }
  if (!name || name.endsWith("/") || /^[~/@]|[\0:?#%*]/.test(name)) return undefined;
  if (["dot", "crystal", "luau", "nextflow"].includes(mode) && !/^\.\.?\//.test(name)) return undefined;
  if (mode === "luau" && /(?:\/init|\.lua[u]?)$/.test(name)) return undefined;
  if (mode === "qml" && !name.endsWith(".js")) return undefined;
  if (mode === "zig" && !/\.(?:zig|zon)$/.test(name)) return undefined;
  if (mode === "godot") {
    // res:// must not escape its own project even in a checkout with nested projects.
    const relative = joinPath("", name);
    return relative ? joinPath(directory, relative) : undefined;
  }
  return joinPath(directory, name);
}

export function resolveLocalImport(files, file, { name, mode, column, kind, reason }) {
  const base = name && importBase(files, file, name, mode);
  if (!base) return { column, kind, reason };
  const targets = candidatesFor(base, mode).filter((candidate) => files.has(candidate));
  return {
    column, kind, target: targets.length === 1 ? targets[0] : undefined,
    reason: targets.length > 1 ? "Multiple eligible local files; no unique target" : "No eligible file resolved",
  };
}
