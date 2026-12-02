import { existsSync, readdirSync } from "node:fs";
import { dirname, extname, isAbsolute, join, relative, sep } from "node:path";

const markersByLanguage = {
  rust: ["Cargo.toml"], python: ["pyrightconfig.json", "pyproject.toml"], go: ["go.mod"],
  markdown: [".marksman.toml", ".git", ".hg", ".svn", ".jj"],
  deno: ["deno.json", "deno.jsonc"], zig: ["build.zig", "build.zig.zon"],
  cue: [join("cue.mod", "module.cue")], dart: ["pubspec.yaml"],
  gleam: ["gleam.toml"], elm: ["elm.json"], clojure: ["deps.edn", "project.clj", "bb.edn", "shadow-cljs.edn"],
  rego: [join(".regal", "config.yaml")],
  nextflow: ["nextflow.config"], erlang: ["rebar.config", "erlang.mk"], al: ["app.json"], ruby: ["Gemfile", ".solargraph.yml"],
  haxe: ["build.hxml"], angular: ["angular.json", "tsconfig.json", "tsconfig.app.json"],
  kotlin: ["settings.gradle.kts", "settings.gradle", "pom.xml", "build.gradle.kts", "build.gradle"],
  lean4: ["lean-toolchain", "lakefile.lean", "lakefile.toml"], gdscript: ["project.godot"],
  julia: ["JuliaProject.toml", "Project.toml"], crystal: ["shard.yml"],
  cpp_ccls: [".ccls", "compile_commands.json", "compile_flags.txt"],
  swift: ["Package.swift", "buildServer.json", "compile_commands.json"], scala: ["build.sbt", "pom.xml", ".scala-build", ".bsp"],
  haskell: ["hie.yaml", "cabal.project", "stack.yaml"], vue: ["tsconfig.json", "jsconfig.json", "package.json"],
  ocaml: ["dune-project", "dune-workspace"], unity: [join("ProjectSettings", "ProjectVersion.txt")],
};

export function inside(root, path) {
  const fromRoot = relative(root, path);
  return !isAbsolute(fromRoot) && fromRoot !== ".." && !fromRoot.startsWith(`..${sep}`);
}

export function manifestFiles(folder, suffix) {
  return readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isFile() && extname(entry.name).toLowerCase() === suffix)
    .map(({ name }) => join(folder, name)).sort();
}

export function hasSolution(folder) {
  return readdirSync(folder, { withFileTypes: true }).some((entry) =>
    entry.isFile() && [".sln", ".slnx"].includes(extname(entry.name).toLowerCase()));
}

export function projectRoot(language, workspace, file) {
  const markers = markersByLanguage[language];
  const manifest = { fsharp: ".fsproj", csharp: ".csproj", roslyn: ".csproj", ada: ".gpr", haskell: ".cabal" }[language];
  if (!markers && !manifest) return workspace;
  let moduleRoot;
  for (let dir = dirname(file); inside(workspace, dir); dir = dirname(dir)) {
    if (language === "roslyn" && hasSolution(dir)) return dir;
    if (manifest && manifestFiles(dir, manifest).length) {
      if (language !== "roslyn") return dir;
      moduleRoot ??= dir;
    }
    if (language === "go" && existsSync(join(dir, "go.work"))) return dir;
    if (markers?.some((marker) => existsSync(join(dir, marker)))) {
      if (language !== "go") return dir;
      moduleRoot ??= dir;
    }
    if (dir === workspace || dir === dirname(dir)) break;
  }
  return ["python", "markdown", "zig", "dart", "clojure", "rego", "nextflow", "erlang", "ada", "ruby", "haxe", "kotlin", "lean4", "julia", "crystal", "cpp_ccls", "haskell", "swift", "scala", "vue", "ocaml"].includes(language) ? workspace : moduleRoot;
}
