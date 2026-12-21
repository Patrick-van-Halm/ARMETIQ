import { constants, realpathSync } from "node:fs";
import { basename, delimiter, dirname, extname, join, resolve } from "node:path";
import { launcherProfiles } from "./lsp-launchers.js";
import { projectRoot } from "./lsp-roots.js";
import { programFinder } from "./program-finder.js";
import { dotnetToolEntries, managedDirectories } from "./lsp-tool-paths.js";
import { unityProfiles } from "./lsp-unity.js";
import { configuredWsl, wslProfiles } from "./lsp-wsl.js";

const windows = process.platform === "win32";
const rustSettings = {
  cargo: { buildScripts: { enable: false } },
  procMacro: { enable: false },
  checkOnSave: false,
  cachePriming: { enable: false },
};

const denoSettings = { enable: true, cacheOnSave: false, suggest: { imports: { autoDiscover: false, hosts: {} } } };

export const serverProfiles = {
  ...wslProfiles,
  ...launcherProfiles,
  ...unityProfiles,
  matlab: {
    label: "MATLAB / Octave", command: "octave-lsp", documentLanguageId: "octave", byteColumns: true,
    trustReason: "octave-lsp reads neighboring .m files and can follow literal addpath entries outside the project.",
    referencesNote: "octave-lsp searches documents opened in this session; unopened files may be omitted.",
  },
  wolfram: {
    label: "Wolfram Language (Woxi)", command: "woxi", args: ["lsp"],
    referencesNote: "Woxi finds references in the active document only.",
  },
  julia_fatou: {
    label: "Fatou", command: "fatou", language: "julia", args: ["--no-config", "lsp"],
    trustReason: "Fatou discovers Julia environments and can index installed package source. ARMETIQ disables Fatou configuration discovery.",
  },
  csharp: {
    label: "Roslyn", command: "Microsoft.CodeAnalysis.LanguageServer", altCommands: ["roslyn-language-server"], args: ["--stdio", "--autoLoadProjects", "--telemetryLevel", "off"],
    readyNotification: "workspace/projectInitializationComplete",
    env: { DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_NOLOGO: "1", MSBUILDDISABLENODEREUSE: "1" },
    trustReason: "Roslyn loads projects with MSBuild, which can execute project build logic and analyzers, and may restore packages.",
  },
  lean4: {
    label: "Lean 4", command: "lean", args: ["--server"], diagnosticBarrier: "textDocument/waitForDiagnostics",
    trustReason: "Lean can run #eval, macros, and elaborators, load native libraries, and invoke Lake for project setup.",
  },
  r: {
    label: "R", command: "Rscript", args: ["--vanilla", "-e", "languageserver::run()"], diagnosticsUnavailable: true,
    settings: { r: { lsp: { diagnostics: false, index_persistent_cache: false } } },
    trustReason: "R Language Server can load installed R packages when analyzing workspace code. ARMETIQ disables startup profiles and lint hooks.",
  },
  kotlin: {
    label: "Kotlin", command: "intellij-server", args: ["--stdio", "--data-sharing=none"], scratchCacheFlag: "--system-path=",
    diagnosticsUnavailable: true, referencesUnavailable: true,
    trustReason: "Kotlin Language Server can run Gradle or Maven to import the project and download dependencies.",
  },
  php_phpantom: {
    label: "PHPantom", language: "php", command: "phpantom_lsp", args: ["--stdio"],
    trustReason: "PHPantom reads Composer metadata and project configuration, which can select external PHP analysis tools.",
  },
  ada: {
    label: "Ada", command: "ada_language_server", diagnosticsUnavailable: true,
    trustReason: "Ada Language Server can run Alire to load the project and generate build configuration.",
  },
  qml: { label: "QML", command: "qmlls", args: ["--no-cmake-calls", "--ignore-settings"], diagnosticsUnavailable: true },
  erlang: {
    label: "Erlang", command: "elp", compiler: "erl", scriptRunner: "escript", args: ["server"], diagnosticsUnavailable: true,
    loadingErrorCode: -32801,
    trustReason: "Erlang Language Platform can run tools such as Rebar3 and evaluate project configuration during discovery.",
  },
  al: {
    label: "AL", command: "altool", args: ["launchlspserver", "--disableTelemetry", "--telemetryLevel", "off", "--nolog"],
    diagnosticsUnavailable: true, referencesUnavailable: true,
    trustReason: "AL Language Server reads Business Central project code, packages, and configuration.",
  },
  solidity: {
    label: "Solidity", command: "nomicfoundation-solidity-language-server",
    npmEntry: "@nomicfoundation/solidity-language-server/out/index.js", diagnosticsUnavailable: true, referencesUnavailable: true,
    initializationOptions: { telemetryEnabled: false },
    trustReason: "Solidity Language Server may execute Hardhat configuration or Forge, and download compiler information.",
  },
  rust: {
    label: "Rust", command: "rust-analyzer",
    initializationOptions: rustSettings, settings: { "rust-analyzer": rustSettings },
  },
  python: {
    label: "Python", command: "pyright-langserver", npmEntry: "pyright/langserver.index.js",
    settings: { python: { analysis: { diagnosticMode: "openFilesOnly" } } },
  },
  python_basedpyright: {
    label: "Basedpyright", language: "python", command: "basedpyright-langserver",
    npmEntry: "basedpyright/langserver.index.js",
    settings: { basedpyright: { analysis: { diagnosticMode: "openFilesOnly" } } },
  },
  python_jedi: { label: "Jedi", language: "python", command: "jedi-language-server" },
  python_pyrefly: {
    label: "Pyrefly", language: "python", command: "pyrefly", args: ["lsp", "--indexing-mode", "lazy-blocking"],
  },
  python_ty: { label: "ty", language: "python", command: "ty", args: ["server"] },
  deno: {
    label: "Deno", language: "typescript", command: "deno", args: ["lsp"],
    settings: { deno: denoSettings }, initializationOptions: denoSettings,
    env: { DENO_NO_UPDATE_CHECK: "1", DENO_NO_PROMPT: "1" },
  },
  typescript_vts: {
    label: "vtsls", language: "typescript", command: "vtsls", npmEntry: "@vtsls/language-server/bin/vtsls.js",
    diagnosticsUnavailable: true,
    settings: {
      vtsls: { autoUseWorkspaceTsdk: false, tsserver: { globalPlugins: [] } },
      typescript: { disableAutomaticTypeAcquisition: true, tsserver: { pluginPaths: [] } },
      javascript: { disableAutomaticTypeAcquisition: true },
    },
  },
  gleam: {
    label: "Gleam", command: "gleam", args: ["lsp"], diagnosticsUnavailable: true,
    trustReason: "Gleam can download project packages and use Git to fetch dependencies.",
  },
  elm: {
    label: "Elm", command: "elm-language-server", npmEntry: "@elm-tooling/elm-language-server/out/node/index.js",
    compiler: "elm", diagnosticsUnavailable: true, loadingErrorCode: -32601,
    trustReason: "Elm Language Server runs the Elm compiler and can download project packages.",
  },
  clojure: {
    label: "Clojure", command: "clojure-lsp", args: ["listen"], diagnosticsUnavailable: true,
    initializationOptions: { "project-specs": [], "source-paths": ["src"], "classpath-config-paths": [], "copy-kondo-configs?": false },
    trustReason: "Clojure LSP can run project-defined classpath commands and load project analysis configuration.",
  },
  perl: {
    label: "Perl", command: "perlnavigator", npmEntry: "perlnavigator-server/out/server.js",
    compiler: "perl", diagnosticsUnavailable: true, referencesUnavailable: true,
    trustReason: "Perl Navigator runs a Perl helper to discover installed modules.",
    env: { PERL5OPT: null, PERL5LIB: null, PERLLIB: null },
  },
  rego: {
    label: "Rego", command: "regal", args: ["language-server"], diagnosticsUnavailable: true, referencesUnavailable: true,
    waitForDocumentAnalysis: true, unversionedDiagnostics: true,
    trustReason: "Regal can load project rules and starts documentation and debugger listeners on this computer.",
    env: { REGAL_DISABLE_VERSION_CHECK: "1" },
  },
  fsharp: {
    label: "F#", command: "fsautocomplete", diagnosticsUnavailable: true,
    trustReason: "FsAutoComplete loads the project with MSBuild, which can execute code defined by the project.",
  },
  csharp_omnisharp: {
    label: "OmniSharp", language: "csharp", command: "OmniSharp", args: ["-lsp"], addWorkspaceFlag: "-s", diagnosticsUnavailable: true,
    trustReason: "OmniSharp loads the project with MSBuild, which can execute code defined by the project.",
  },
  dart: {
    label: "Dart", command: "dart", diagnosticsUnavailable: true, scratchCacheFlag: "--cache=",
    args: ["language-server", "--protocol=lsp", "--suppress-analytics", "--no-plugins"],
  },
  latex: {
    label: "LaTeX", command: "texlab", args: ["run"], diagnosticsUnavailable: true,
    initializationOptions: { skipDistro: true },
    settings: { texlab: { build: { onSave: false }, chktex: { onOpenAndSave: false, onEdit: false },
      experimental: { followPackageLinks: false }, hover: { symbols: "none" } } },
  },
  fortran: {
    label: "Fortran", command: "fortls", args: ["--disable_autoupdate"], diagnosticsUnavailable: true,
    // A trusted config prevents workspace settings from re-enabling Fortran preprocessing.
    fortlsConfig: { disable_autoupdate: true, pp_suffixes: [".armetiq-preprocessing-disabled"] },
  },
  svelte: {
    label: "Svelte", command: "svelteserver", npmEntry: "svelte-language-server/bin/server.js",
    initializationOptions: { isTrusted: false },
  },
  zig: {
    label: "Zig", command: "zls", diagnosticsUnavailable: true,
    env: { PATH: "", NoDefaultCurrentDirectoryInExePath: "1" },
  },
  cue: { label: "CUE", command: "cue", args: ["lsp"], env: { CUE_REGISTRY: "none" }, diagnosticsUnavailable: true },
  luau: {
    label: "Luau", command: "luau-lsp", args: ["lsp", "--stdio"],
    settings: { "luau-lsp": { plugin: { enabled: false } } },
  },
  hlsl: {
    label: "HLSL", command: "shader-language-server", args: ["--hlsl", "--stdio"],
    addWorkspaceFlag: "--cwd",
  },
  systemverilog: {
    label: "SystemVerilog", command: "verible-verilog-ls",
    env: { VERIBLE_LS_PROJECTROOT_OVERRIDE: null },
  },
  php: {
    label: "PHP", command: "intelephense", npmEntry: "intelephense/lib/intelephense.js",
    settings: { intelephense: { telemetry: { enabled: false } } },
    scratchStorage: true, readyNotification: "indexingEnded", diagnosticsUnavailable: true,
  },
  go: { label: "Go", command: "gopls", args: ["serve"] },
  cpp: {
    label: "C/C++", command: "clangd", args: ["--enable-config=false", "--clang-tidy=false"],
    env: { CLANGD_FLAGS: "" },
  },
  bash: {
    label: "Bash", command: "bash-language-server", npmEntry: "bash-language-server/out/cli.js", args: ["start"],
    waitForDocumentAnalysis: true,
  },
  json: {
    label: "JSON/JSONC", command: "vscode-json-language-server",
    npmEntry: "vscode-langservers-extracted/bin/vscode-json-language-server",
    initializationOptions: { handledSchemaProtocols: ["file"] },
    settings: { json: { validate: { enable: true } } },
  },
  yaml: {
    label: "YAML", command: "yaml-language-server", npmEntry: "yaml-language-server/bin/yaml-language-server",
    settings: { yaml: { schemaStore: { enable: false }, validate: true } },
    // Ask the client to resolve remote schemas; the client does not fetch them.
    setupNotification: "yaml/registerContentRequest", unversionedDiagnostics: true,
  },
  html: {
    label: "HTML", command: "vscode-html-language-server",
    npmEntry: "vscode-langservers-extracted/bin/vscode-html-language-server",
  },
  css: {
    label: "CSS/SCSS", command: "vscode-css-language-server",
    npmEntry: "vscode-langservers-extracted/bin/vscode-css-language-server",
    settings: { css: { validate: true }, scss: { validate: true } },
  },
  markdown: { label: "Markdown", command: "marksman", args: ["server"], diagnosticsUnavailable: true },
  lua: {
    label: "Lua", command: "lua-language-server", diagnosticsUnavailable: true,
    // An app-owned CLI config takes precedence over executable workspace plug-ins.
    luaConfig: {
      "Lua.runtime.plugin": [],
      "Lua.workspace.checkThirdParty": "Disable",
      "Lua.workspace.userThirdParty": [],
    },
  },
  terraform: {
    label: "Terraform", command: "terraform-ls", args: ["serve"], diagnosticsUnavailable: true,
    initializationOptions: { experimentalFeatures: { validateOnSave: false } },
    // Navigation works without the Terraform CLI or provider subprocesses.
    env: { PATH: "", NoDefaultCurrentDirectoryInExePath: "1" },
  },
  toml: {
    label: "TOML", command: "taplo", args: ["lsp", "--no-auto-config", "stdio"],
    // Taplo starts its default remote schema catalogs when initialized with workspace folders.
    singleFile: true,
    settings: { evenBetterToml: { schema: { enabled: false, catalogs: [] }, taplo: { configFile: { enabled: false } } } },
    // Taplo can send an empty, unversioned report before publishing actual validation errors.
    diagnosticsUnavailable: true,
  },
};

export function languageFor(path) {
  const name = basename(path).toLowerCase();
  if ([".bashrc", ".bash_profile", ".bash_login"].includes(name)) return "bash";
  if (["gemfile", "rakefile"].includes(name)) return "ruby";
  switch (extname(path).toLowerCase()) {
    case ".rs": return "rust";
    case ".py": case ".pyi": return "python";
    case ".go": return "go";
    case ".js": case ".jsx": case ".mjs": case ".cjs":
    case ".ts": case ".tsx": case ".mts": case ".cts": return "typescript";
    case ".svelte": return "svelte";
    case ".dart": return "dart";
    case ".adb": case ".ads": case ".ada": return "ada";
    case ".qml": return "qml";
    case ".erl": case ".hrl": return "erlang";
    case ".ex": case ".exs": return "elixir";
    case ".al": return "al";
    case ".bsl": case ".os": return "bsl";
    case ".hx": return "haxe";
    case ".sol": return "solidity";
    case ".nf": return "nextflow";
    case ".java": return "java";
    case ".groovy": case ".gvy": return "groovy";
    case ".kt": case ".kts": return "kotlin";
    case ".lean": return "lean4";
    case ".nix": return "nix";
    case ".jl": return "julia";
    case ".m": return "matlab";
    case ".wl": case ".wls": return "wolfram";
    case ".cr": return "crystal";
    case ".hs": case ".lhs": return "haskell";
    case ".pas": case ".pp": case ".lpr": return "pascal";
    case ".ml": case ".mli": return "ocaml";
    case ".scala": case ".sc": return "scala";
    case ".swift": return "swift";
    case ".vue": return "vue";
    case ".gd": return "gdscript";
    case ".mrc": return "msl";
    case ".r": return "r";
    case ".ps1": case ".psm1": case ".psd1": return "powershell";
    case ".rb": case ".rake": case ".gemspec": return "ruby";
    case ".gleam": return "gleam";
    case ".elm": return "elm";
    case ".pl": case ".pm": return "perl";
    case ".rego": return "rego";
    case ".clj": case ".cljs": case ".cljc": case ".edn": return "clojure";
    case ".fs": case ".fsi": return "fsharp";
    case ".cs": return "csharp";
    case ".tex": case ".sty": case ".cls": case ".bib": return "latex";
    case ".f": case ".for": case ".f90": case ".f95": case ".f03": case ".f08": return "fortran";
    case ".zig": case ".zon": return "zig";
    case ".cue": return "cue";
    case ".luau": return "luau";
    case ".hlsl": case ".hlsli": return "hlsl";
    case ".sv": case ".svh": case ".v": case ".vh": return "systemverilog";
    case ".php": case ".phtml": return "php";
    case ".c": case ".h": case ".cc": case ".cpp": case ".cxx": case ".hh": case ".hpp": case ".hxx": return "cpp";
    case ".htm": case ".html": return "html";
    case ".css": case ".scss": return "css";
    case ".toml": return "toml";
    case ".md": case ".markdown": return "markdown";
    case ".lua": return "lua";
    case ".tf": return "terraform";
    case ".sh": case ".bash": return "bash";
    case ".json": case ".jsonc": return "json";
    case ".yaml": case ".yml": return "yaml";
    default: return undefined;
  }
}

export function selectServer(cwd, file, servers, requested) {
  const language = languageFor(file);
  if (requested) {
    if (requested === "typescript") return language === "typescript" ? requested : undefined;
    if (requested === "angular") return language === "html" || extname(file).toLowerCase() === ".ts" ? requested : undefined;
    if (!Object.hasOwn(serverProfiles, requested)) return undefined;
    return (serverProfiles[requested].language ?? requested) === language ? requested : undefined;
  }
  if (language === "typescript") {
    const path = resolve(cwd, file.replace(/^@/, ""));
    return servers.deno && projectRoot("deno", cwd, path) ? "deno" : language;
  }
  if (language === "csharp" && projectRoot("unity", cwd, resolve(cwd, file.replace(/^@/, "")))) return "csharp_unity";
  if (!language || servers[language]) return language;
  const alternatives = Object.keys(serverProfiles).filter((key) => serverProfiles[key].language === language && !serverProfiles[key].explicitOnly);
  return alternatives.find((key) => servers[key]) ?? (alternatives.length === 1 ? alternatives[0] : language);
}

export function documentLanguage(language, file) {
  const extension = extname(file);
  if (language === "bash") return "shellscript";
  if (language === "haskell" && extension.toLowerCase() === ".lhs") return "lhaskell";
  if (language === "ocaml" && extension.toLowerCase() === ".mli") return "ocaml.interface";
  if (language === "cpp" && extension === ".c") return "c";
  if (language === "css" && extension.toLowerCase() === ".scss") return "scss";
  if (language === "json" && extension.toLowerCase() === ".jsonc") return "jsonc";
  if (language === "zig" && extension.toLowerCase() === ".zon") return "zon";
  if (language === "latex" && extension.toLowerCase() === ".bib") return "bibtex";
  if (language === "typescript") {
    switch (extension.toLowerCase()) {
      case ".jsx": return "javascriptreact";
      case ".tsx": return "typescriptreact";
      case ".js": case ".mjs": case ".cjs": return "javascript";
      default: return "typescript";
    }
  }
  return language === "lean4" ? "lean" : language;
}

export function installedServers(cwd, path = process.env.PATH ?? "", env = process.env) {
  const { directories, has, executable: lookupExecutable, outsideWorkspace } = programFinder(cwd, [path, ...managedDirectories(env)].join(delimiter), { bulk: true });
  const executables = new Map();
  const executable = (name) => {
    if (!executables.has(name)) executables.set(name, lookupExecutable(name));
    return executables.get(name);
  };
  const findProgram = ({ command, altCommands = [] }) => {
    for (const name of [command, ...altCommands]) {
      const file = executable(name);
      if (file) return file;
    }
    return altCommands.flatMap((name) => dotnetToolEntries(name, env)).find((file) => outsideWorkspace(file, constants.X_OK));
  };
  const servers = {};
  for (const [language, profile] of Object.entries(serverProfiles)) {
    if (profile.wslEntry) {
      const server = configuredWsl(profile, env, (file) => outsideWorkspace(file, constants.X_OK));
      if (server) servers[language] = server;
      continue;
    }
    const { command, npmEntry, compiler, scriptRunner, entryEnv, entryDirectory, entrySuffix, args = npmEntry ? ["--stdio"] : [] } = profile;
    const compilerPath = compiler ? executable(compiler) : undefined;
    const scriptRunnerPath = scriptRunner ? executable(scriptRunner) : undefined;
    if (entryEnv) {
      const entry = outsideWorkspace(env[entryEnv], profile.executableEntry ? constants.X_OK : constants.R_OK, entryDirectory);
      const program = profile.executableEntry ? entry : executable(command);
      if (!program || !entry || (entrySuffix && extname(entry).toLowerCase() !== entrySuffix)) continue;
      let entryFiles;
      if (profile.resolveEntry) {
        try {
          entryFiles = profile.resolveEntry(entry, (file) => outsideWorkspace(file, constants.R_OK), env,
            (dir) => outsideWorkspace(dir, constants.R_OK, true));
        } catch {
          continue;
        }
        if (!entryFiles) continue;
      }
      servers[language] = { ...profile, executable: program, args: profile.entryArgs?.(entry, entryFiles) ?? args, entry, entryFiles, compilerPath, scriptRunnerPath };
      continue;
    }
    const program = findProgram(profile);
    if (program) {
      let zigLib;
      if (language === "zig") {
        const zig = executable("zig");
        if (zig) {
          const bin = dirname(realpathSync(zig));
          zigLib = [join(bin, "lib"), resolve(bin, "../lib/zig"), resolve(bin, "../lib")]
            .find((dir) => outsideWorkspace(join(dir, "std", "std.zig"), constants.R_OK));
        }
      }
      servers[language] = { ...profile, executable: program, args, zigLib, compilerPath, scriptRunnerPath };
      continue;
    }
    if (!windows || !npmEntry) continue;
    // npm's .cmd shims require a shell; use the known JS entry point instead.
    const script = directories.filter((dir) => has(dir, `${command}.cmd`))
      .flatMap((dir) => [join(dir, "node_modules", npmEntry), join(dirname(dir), npmEntry)])
      .find((file) => outsideWorkspace(file, constants.R_OK));
    const node = script && executable("node");
    if (node) servers[language] = { ...profile, executable: node, args: [script, ...args], compilerPath };
  }
  return servers;
}
