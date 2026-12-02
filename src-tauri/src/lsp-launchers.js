import { copyFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const javaEnv = {
  JAVA_TOOL_OPTIONS: null, JDK_JAVA_OPTIONS: null, _JAVA_OPTIONS: null,
  CLIENT_PORT: null, CLIENT_HOST: null, STDIN_PORT: null, STDOUT_PORT: null,
};
const rubyEnv = { RUBYOPT: null, RUBYLIB: null, BUNDLE_BIN_PATH: null };
const javaSettings = { java: {
  import: { gradle: { enabled: false, offline: { enabled: true }, wrapper: { enabled: false }, annotationProcessing: { enabled: false } },
    maven: { enabled: false, offline: { enabled: true } } },
  maven: { downloadSources: false }, autobuild: { enabled: false },
} };

// A launcher is selected from an app/user environment variable, never workspace configuration.
export const launcherProfiles = {
  vue: {
    label: "Vue", command: "node", entryEnv: "ARMETIQ_VUE_LS_PROJECT", entryDirectory: true,
    resolveEntry: vueFiles, vueCompanion: true, diagnosticsUnavailable: true,
    entryArgs: (_entry, files) => [files.server, "--stdio"],
    trustReason: "Vue's TypeScript companion can load TypeScript plug-ins configured by the project, which execute code.",
  },
  julia: {
    label: "Julia LanguageServer.jl", command: "julia", entryEnv: "ARMETIQ_JULIA_LS_PROJECT", entryDirectory: true,
    resolveEntry: juliaFiles, diagnosticsUnavailable: true, locateDeclarationName: true, analyzeBeforeReferences: true,
    trustReason: "LanguageServer.jl can import project dependencies, which runs Julia package code. ARMETIQ disables startup files and symbol-cache downloads.",
  },
  gdscript: {
    label: "Godot", command: "Godot", entryEnv: "ARMETIQ_GODOT_EXE", executableEntry: true, entrySuffix: ".exe",
    resolveEntry: godotFiles, diagnosticsUnavailable: true,
    trustReason: "Godot starts a headless editor and can import project assets and write .godot data. ARMETIQ uses recovery mode, not a sandbox.",
  },
  msl: {
    label: "mIRC", command: "python", entryEnv: "ARMETIQ_MSL_LSP_SCRIPT", entrySuffix: ".py",
    entryArgs: (entry) => ["-P", entry], diagnosticsUnavailable: true, referencesUnavailable: true,
  },
  elixir: {
    label: "ElixirLS", command: "erl", entryEnv: "ARMETIQ_ELIXIR_LS_BUILD", entryDirectory: true, resolveEntry: elixirFiles,
    diagnosticsUnavailable: true, referencesUnavailable: true, singleFile: true,
    settings: { elixirLS: { autoBuild: false, fetchDeps: false, dialyzerEnabled: false, enableTestLenses: false } },
    trustReason: "ElixirLS can expand workspace macros during analysis. ARMETIQ does not run the package bootstrap or load the Mix project.",
  },
  angular: {
    label: "Angular", command: "node", language: "typescript", entryEnv: "ARMETIQ_ANGULAR_LSP_SCRIPT",
    entryArgs: (entry) => {
      const modules = resolve(entry, "../../../..");
      return [entry, "--stdio", "--tsProbeLocations", modules, "--ngProbeLocations", modules];
    },
    unversionedDiagnostics: true, referencesFromTypescript: true,
    templateOwnerMethod: "angular/getComponentsWithTemplateFile",
    trustReason: "Angular Language Service loads the project's TypeScript configuration and analyzes templates and dependencies.",
  },
  groovy: {
    label: "Groovy", command: "java", entryEnv: "ARMETIQ_GROOVY_LSP_JAR", entrySuffix: ".jar",
    env: javaEnv, diagnosticsUnavailable: true,
    trustReason: "Groovy Language Server compiles source for analysis, which can run Groovy AST transformations.",
  },
  nextflow: {
    label: "Nextflow", command: "java", entryEnv: "ARMETIQ_NEXTFLOW_LSP_JAR", entrySuffix: ".jar",
    env: javaEnv, trustReason: "Nextflow can load project Groovy and JAR files, and may query the plugin registry.",
  },
  java: {
    label: "Java", command: "java", entryEnv: "ARMETIQ_JDTLS_HOME", entryDirectory: true, resolveEntry: javaFiles,
    settings: javaSettings, initializationOptions: { settings: javaSettings }, env: javaEnv,
    diagnosticsUnavailable: true, readyNotification: "language/status", readyType: "ServiceReady",
    trustReason: "Java Language Server analyzes the project classpath. Only use it with projects you trust, even though Maven and Gradle imports are off.",
  },
  powershell: {
    label: "PowerShell", command: "powershell", entryEnv: "ARMETIQ_PSES_SCRIPT", entrySuffix: ".ps1",
    initializationOptions: { enableProfileLoading: false, enableShellIntegration: false },
    settings: { powershell: { enableProfileLoading: false } }, diagnosticsUnavailable: true, referencesUnavailable: true,
    trustReason: "PowerShell Editor Services can load modules while resolving commands. Your PowerShell profile will not be loaded.",
  },
  bsl: {
    label: "BSL", command: "java", entryEnv: "ARMETIQ_BSL_LSP_JAR", entrySuffix: ".jar",
    env: javaEnv, versionedDiagnosticMethod: "textDocument/x-diagnostics",
    trustReason: "BSL Language Server reads and indexes project configuration and source files.",
  },
  haxe: {
    label: "Haxe", command: "node", entryEnv: "ARMETIQ_HAXE_LSP_SCRIPT", entrySuffix: ".js",
    compiler: "haxe", scriptRunner: "haxelib", diagnosticsUnavailable: true,
    activeFileNotification: "haxe/didChangeActiveTextEditor", loadingErrorCode: -32601,
    settings: { haxe: { enableDiagnostics: false, buildCompletionCache: false, enableCompilationServer: false } },
    trustReason: "The Haxe compiler can run project macros, even when it produces no output files.",
  },
  ruby: {
    label: "Ruby LSP", command: "ruby", entryEnv: "ARMETIQ_RUBY_LSP_SCRIPT",
    env: rubyEnv, diagnosticsUnavailable: true,
    trustReason: "Ruby LSP can run workspace add-ons. ARMETIQ skips automatic Bundler setup.",
  },
  ruby_solargraph: {
    label: "Solargraph", command: "ruby", language: "ruby", entryEnv: "ARMETIQ_SOLARGRAPH_SCRIPT",
    initializationOptions: { diagnostics: false, formatting: false }, diagnosticsUnavailable: true, referencesUnavailable: true,
    env: { ...rubyEnv, BUNDLE_GEMFILE: null },
    trustReason: "Solargraph can evaluate gemspecs, invoke Bundler, and load project plug-ins.",
  },
};

function vueFiles(pluginRoot, outsideFile) {
  const modules = join(pluginRoot, "node_modules");
  const server = outsideFile(join(modules, "@vue", "language-server", "bin", "vue-language-server.js"));
  const tsserver = outsideFile(join(modules, "typescript", "lib", "tsserver.js"));
  const plugin = outsideFile(join(modules, "@vue", "typescript-plugin", "package.json"));
  return server && tsserver && plugin ? { server, tsserver, pluginRoot } : undefined;
}

function juliaFiles(project, outsideFile, env, outsideDirectory) {
  const depot = outsideDirectory(env.ARMETIQ_JULIA_LS_DEPOT ?? join(homedir(), ".julia"));
  return depot && outsideFile(join(project, "Project.toml")) ? { depot } : undefined;
}

function godotFiles(executable, outsideFile, env) {
  if (process.platform !== "win32" || !env.SystemRoot) return undefined;
  const folder = dirname(executable);
  // Self-contained mode bypasses the isolated APPDATA directory.
  if (["_sc_", "._sc_"].some((name) => existsSync(join(folder, name)))) return undefined;
  const netstat = outsideFile(join(env.SystemRoot, "System32", "netstat.exe"));
  return netstat ? { netstat } : undefined;
}

function elixirFiles(build, outsideFile, env, outsideDirectory) {
  const lib = outsideDirectory(env.ARMETIQ_ELIXIR_LIB);
  const mixHome = outsideDirectory(env.MIX_HOME ?? join(homedir(), ".mix"));
  if (!lib || !mixHome) return undefined;
  const compiler = outsideFile(join(lib, "elixir", "ebin", "elixir.beam"));
  const archiveDir = join(mixHome, "archives");
  const hex = readdirSync(archiveDir).some((name) => /^hex-[\w.-]+$/.test(name) &&
    outsideFile(join(archiveDir, name, name, "ebin", "Elixir.Hex.beam")));
  const ebins = readdirSync(build, { withFileTypes: true }).filter((entry) => entry.isDirectory())
    .map(({ name }) => outsideDirectory(join(build, name, "ebin"))).filter(Boolean);
  const server = outsideFile(join(build, "language_server", "ebin", "Elixir.ElixirLS.LanguageServer.beam"));
  return compiler && hex && server ? { lib, compiler: dirname(compiler), ebins, mixHome } : undefined;
}

function javaFiles(home, outsideFile) {
  const platform = { win32: "win", linux: "linux", darwin: "mac" }[process.platform];
  if (!platform) return undefined;
  const base = join(home, "plugins");
  try {
    const launcher = readdirSync(base).filter((name) => /^org\.eclipse\.equinox\.launcher_[\w.-]+\.jar$/.test(name));
    const jar = launcher.length === 1 && outsideFile(join(base, launcher[0]));
    const configuration = outsideFile(join(home, `config_${platform}`, "config.ini"));
    return jar && configuration ? { jar, configuration } : undefined;
  } catch {
    return undefined;
  }
}

export function prepareLauncher(server, scratch, root) {
  const home = [`-Duser.home=${scratch}`, `-Djava.io.tmpdir=${scratch}`];
  switch (server.entryEnv) {
    case "ARMETIQ_JULIA_LS_PROJECT": {
      const depot = server.entryFiles.depot;
      const expression = 'using LanguageServer; run(LanguageServerInstance(stdin, stdout, ARGS[1], ENV["JULIA_DEPOT_PATH"], nothing, ARGS[2], false))';
      return { ...server, args: ["--startup-file=no", "--history-file=no", `--project=${server.entry}`, "-e", expression,
        root, join(scratch, "symbolstore")], env: { JULIA_DEPOT_PATH: depot, JULIA_LOAD_PATH: process.platform === "win32" ? "@;@stdlib" : "@:@stdlib" } };
    }
    case "ARMETIQ_GODOT_EXE":
      return { ...server, ownedTcp: server.entryFiles.netstat, args: [
        "--headless", "--editor", "--recovery-mode", "--path", root, "--lsp-port", "0", "--log-file", join(scratch, "godot.log"),
      ], env: { APPDATA: scratch, LOCALAPPDATA: scratch } };
    case "ARMETIQ_ELIXIR_LS_BUILD": {
      const { lib, compiler, ebins, mixHome } = server.entryFiles;
      return { ...server, launchRoot: scratch, args: [
        "-noshell", "-elixir_root", lib, "-pa", compiler, "-pa", ...ebins,
        "-s", "elixir", "start_cli", "-kernel", "standard_io_encoding", "latin1",
        "+sbwt", "none", "+sbwtdcpu", "none", "+sbwtdio", "none", "-extra", "-e", "ElixirLS.LanguageServer.main()",
      ], env: {
        HOME: scratch, USERPROFILE: scratch, APPDATA: scratch, LOCALAPPDATA: scratch, MIX_HOME: mixHome,
        HEX_HOME: scratch, XDG_CACHE_HOME: scratch, MIX_INSTALL_DIR: scratch, ERL_CRASH_DUMP: join(scratch, "erl_crash.dump"),
        MIX_ENV: "prod", ELS_MODE: "language_server", MIX_OS_DEPS_COMPILE_PARTITION_COUNT: null, ELIXIR_ERL_OPTIONS: null,
        ERL_AFLAGS: null, ERL_FLAGS: null, ERL_ZFLAGS: null, ERL_LIBS: null, ELS_LOCAL: null, MIX_INSTALL_FORCE: null,
      } };
    }
    case "ARMETIQ_GROOVY_LSP_JAR":
    case "ARMETIQ_NEXTFLOW_LSP_JAR":
      return { ...server, args: [...home, "-jar", server.entry] };
    case "ARMETIQ_BSL_LSP_JAR": {
      const configuration = join(scratch, "server.json");
      writeFileSync(configuration, "{}");
      return { ...server, args: [...home, "-jar", server.entry, "lsp", "--configuration", configuration], env: {
        ...server.env, SPRING_APPLICATION_JSON: null, SPRING_CONFIG_IMPORT: null, SPRING_CONFIG_ADDITIONAL_LOCATION: null,
        SPRING_PROFILES_ACTIVE: null, SPRING_CONFIG_LOCATION: "optional:classpath:/,optional:classpath:/config/",
      } };
    }
    case "ARMETIQ_HAXE_LSP_SCRIPT": {
      const build = join(root, "build.hxml");
      return { ...server, args: [server.entry, "--stdio"], initializationOptions: {
        displayArguments: existsSync(build) ? [build, "--no-output"] : [],
        displayServerConfig: { path: server.compilerPath, env: {}, arguments: [], useSocket: false },
        haxelibConfig: { executable: server.scriptRunnerPath },
      } };
    }
    case "ARMETIQ_RUBY_LSP_SCRIPT":
      return { ...server, args: [server.entry], env: {
        // Ruby LSP skips project bundle setup when BUNDLE_GEMFILE is set.
        ...server.env, BUNDLE_GEMFILE: join(scratch, "Gemfile"), BUNDLE_USER_HOME: join(scratch, "bundle"), BUNDLE_IGNORE_CONFIG: "1",
      } };
    case "ARMETIQ_JDTLS_HOME": {
      const configuration = join(scratch, "configuration");
      mkdirSync(configuration);
      copyFileSync(server.entryFiles.configuration, join(configuration, "config.ini"));
      return { ...server, args: [
        ...home, "-Declipse.application=org.eclipse.jdt.ls.core.id1", "-Dosgi.bundles.defaultStartLevel=4",
        "-Declipse.product=org.eclipse.jdt.ls.core.product", `-Dosgi.install.area=${pathToFileURL(server.entry).href}`,
        "-Xmx1G", "--add-modules=ALL-SYSTEM",
        "--add-opens", "java.base/java.util=ALL-UNNAMED", "--add-opens", "java.base/java.lang=ALL-UNNAMED",
        "-jar", server.entryFiles.jar, "-configuration", configuration, "-data", join(scratch, "data"),
      ] };
    }
    case "ARMETIQ_PSES_SCRIPT":
      return { ...server, args: [
        "-NoLogo", "-NoProfile", "-NonInteractive", "-File", server.entry,
        "-HostName", "ARMETIQ", "-HostProfileId", "ArmetiqLsp", "-HostVersion", "1.0.0",
        "-BundledModulesPath", dirname(dirname(server.entry)),
        "-LogPath", join(scratch, "pses.log"), "-LogLevel", "Warning",
        "-SessionDetailsPath", join(scratch, "session.json"), "-Stdio", "-LanguageServiceOnly",
      ] };
    case "ARMETIQ_SOLARGRAPH_SCRIPT":
      return { ...server, args: [server.entry, "stdio"], env: { ...server.env, SOLARGRAPH_CACHE: scratch } };
    default:
      throw new Error("Unsupported language-server launcher.");
  }
}
