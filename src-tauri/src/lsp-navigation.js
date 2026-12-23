import { mkdtempSync, writeFileSync } from "node:fs";
import { realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, relative, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { checkWorkspacePath, reuseCodeEvidence, SymbolLookupError, workspacePathProblem } from "./code-navigation.js";
import { lspCodeActions, lspSymbolAction, prepareHierarchy } from "./lsp-actions.js";
import { projectSetupIssue, serverProject, serverSetupIssue } from "./lsp-discovery.js";
import { prepareLauncher } from "./lsp-launchers.js";
import { extract, locationsOf, referenceLabels, utf16Column } from "./lsp-locations.js";
import { fileKey, OpenProject } from "./lsp-project.js";
import { hasSolution, inside, manifestFiles } from "./lsp-roots.js";
import { selectServer } from "./lsp-servers.js";
import { ensureUnitySolution } from "./lsp-unity.js";
import { prepareWsl, wslMountPath } from "./lsp-wsl.js";

const pageSize = 50;
const fileActions = new Set(["diagnostics", "fixes", "fix"]);
// Actions that need the server's cross-file index.
const indexedActions = new Set(["references", "diagnostics", "callers", "callees", "graphTrace", "implementations", "rename", "fixes", "fix"]);
const kinds = ["", "file", "module", "namespace", "package", "class", "method", "property", "field", "constructor", "enum", "interface", "function", "variable", "const", "string", "number", "boolean", "array", "object", "key", "null", "enum member", "struct", "event", "operator", "type parameter"];

function flatten(symbols, language, parents = []) {
  return (symbols ?? []).flatMap((symbol) => {
    const position = (symbol.selectionRange ?? symbol.location?.range)?.start;
    const names = [...(symbol.containerName ? [symbol.containerName] : parents), symbol.name];
    // These servers return full bodies as flat symbol locations.
    const range = symbol.range ?? (["html", "fortran", "elm", "groovy"].includes(language) ? symbol.location?.range : undefined);
    const row = { name: symbol.name, names, kind: kinds[symbol.kind] || "symbol", position, range };
    return [...(position ? [row] : []), ...flatten(symbol.children, language, names)];
  });
}

export class LspNavigator {
  projects = new Map();
  approvals = new Map();
  closed = false;

  constructor(cwd, servers, typescript) {
    this.cwd = cwd;
    this.servers = servers;
    this.typescript = typescript;
  }

  async close() {
    this.closed = true;
    for (const { client } of this.projects.values()) client.close();
    this.projects.clear();
    this.approvals.clear();
    const scratches = [this.luaScratch, this.zigScratch, this.serverScratch, this.launcherScratch].filter(Boolean);
    this.luaScratch = undefined;
    this.zigScratch = undefined;
    this.serverScratch = undefined;
    this.launcherScratch = undefined;
    await Promise.all(scratches.map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })));
  }

  prepare(server, root, workspace) {
    if (server.wsl) {
      let config;
      if (server.definitionOnly) {
        this.launcherScratch ??= mkdtempSync(join(tmpdir(), "armetiq-lsp-launch-"));
        const path = join(this.launcherScratch, "ansible.cfg");
        config = wslMountPath(path);
        if (!config) throw new SymbolLookupError("Ansible needs a Windows drive for temporary files.");
        writeFileSync(path, "[defaults]\n");
      }
      const prepared = prepareWsl(server, root, workspace, config);
      if (!prepared) throw new SymbolLookupError("WSL language servers currently need a workspace on a Windows drive.");
      return prepared;
    }
    if (server.entryArgs) return server;
    if (server.entryEnv || ["altool", "ada_language_server", "Rscript"].includes(server.command)) {
      this.launcherScratch ??= mkdtempSync(join(tmpdir(), "armetiq-lsp-launch-"));
      const scratch = mkdtempSync(join(this.launcherScratch, "project-"));
      if (server.entryEnv) return prepareLauncher(server, scratch, root);
      if (server.command === "Rscript") {
        const empty = join(scratch, "empty.R");
        writeFileSync(empty, "");
        return { ...server, env: {
          R_PROFILE: empty, R_PROFILE_USER: empty, R_ENVIRON: empty, R_ENVIRON_USER: empty,
          R_LANGSVR_PACKAGE_CACHE_DIR: scratch,
        } };
      }
      if (server.command === "altool") {
        return { ...server, args: [...server.args, "--outfolder", scratch, root] };
      }
      const projects = manifestFiles(root, ".gpr");
      const ada = projects.length === 1 ? { projectFile: projects[0], enableIndexing: true } : { enableIndexing: true };
      return { ...server, env: { HOME: scratch, USERPROFILE: scratch }, settings: { ada }, initializationOptions: { ada } };
    }
    if (server.scriptRunner) {
      return { ...server, args: [...server.args, "--erl", server.compilerPath, "--escript", server.scriptRunnerPath] };
    }
    if (server.compiler === "perl") {
      const perlnavigator = {
        perlPath: server.compilerPath, perlParams: [], perlCompileEnabled: false, perlcriticEnabled: false,
        perlimportsLintEnabled: false, perlimportsTidyEnabled: false, perltidyEnabled: false,
        includePaths: [], includeLib: false, enableProgress: false,
      };
      return { ...server, settings: { perlnavigator } };
    }
    if (server.compiler === "elm") {
      const elmLS = {
        elmPath: server.compilerPath, disableElmLSDiagnostics: true, elmReviewDiagnostics: "off",
        onlyUpdateDiagnosticsOnSave: true, skipInstallPackageConfirmation: false,
      };
      return { ...server, initializationOptions: elmLS, settings: { elmLS } };
    }
    if (server.addWorkspaceFlag) return { ...server, args: [...server.args, server.addWorkspaceFlag, root] };
    if (server.scratchStorage || server.scratchCacheFlag || server.fortlsConfig) {
      this.serverScratch ??= mkdtempSync(join(tmpdir(), "armetiq-lsp-storage-"));
      if (server.scratchCacheFlag) {
        const scratch = mkdtempSync(join(this.serverScratch, "project-"));
        return { ...server, args: [...server.args, `${server.scratchCacheFlag}${scratch}`] };
      }
      if (server.fortlsConfig) {
        const config = join(this.serverScratch, "fortls.json");
        writeFileSync(config, JSON.stringify(server.fortlsConfig), { mode: 0o600 });
        return { ...server, args: [...server.args, "--config", config] };
      }
      return { ...server, initializationOptions: { globalStoragePath: this.serverScratch, storagePath: this.serverScratch } };
    }
    if (server.zigLib) {
      this.zigScratch ??= mkdtempSync(join(tmpdir(), "armetiq-zls-"));
      const config = join(this.zigScratch, "config.json");
      const settings = {
        zig_lib_path: server.zigLib, global_cache_path: this.zigScratch,
        enable_build_on_save: false, prefer_ast_check_as_child_process: false,
      };
      writeFileSync(config, JSON.stringify(settings), { mode: 0o600 });
      return { ...server, args: [...server.args, "--config-path", config], initializationOptions: settings };
    }
    if (!server.luaConfig) return server;
    this.luaScratch ??= mkdtempSync(join(tmpdir(), "armetiq-luals-"));
    const config = join(this.luaScratch, "config.json");
    writeFileSync(config, JSON.stringify(server.luaConfig), { mode: 0o600 });
    return {
      ...server,
      args: [...server.args, `--configpath=${config}`, `--logpath=${this.luaScratch}`, `--metapath=${this.luaScratch}`],
    };
  }

  label(path) {
    checkWorkspacePath(path);
    return relative(this.cwd, path).replaceAll("\\", "/");
  }

  async authorize(key, server, root, approve, signal) {
    if (!server.trustReason) return;
    if (!approve) throw new SymbolLookupError(`${server.label} requires approval through ARMETIQ before it can start.`);
    if (!this.approvals.has(key)) {
      this.approvals.set(key, Promise.resolve().then(() => approve(server.label, root, server.trustReason, signal)));
    }
    const allowed = await this.approvals.get(key);
    signal?.throwIfAborted();
    if (allowed !== true) {
      throw new SymbolLookupError(`${server.label} was not approved for this project in this session. Use read or grep instead.`);
    }
  }

  // Re-sync open documents after ARMETIQ writes files, so later lookups see the change.
  async sync(files, signal) {
    const keys = new Set(files.map(fileKey));
    for (const project of this.projects.values()) {
      if (project.client.closed) continue;
      for (const key of project.files.keys()) {
        if (!keys.has(key)) continue;
        const file = project.filePath(project.files.get(key).uri);
        await project.open(file, project.server.language, signal).catch(() => project.files.delete(key));
      }
    }
  }

  async run({ action, path, symbol, line, column, skip = 0, newName, server: requested }, signal, approve, traceProjects) {
    signal?.throwIfAborted();
    if (this.closed) throw new SymbolLookupError("The language-server session is closed.");
    const resolved = resolve(this.cwd, path.replace(/^@/, ""));
    const id = selectServer(this.cwd, resolved, this.servers, requested);
    if (requested && !id) throw new SymbolLookupError(`Server ${requested} does not handle that file type.`);
    const server = this.servers[id];
    const issue = serverSetupIssue(id, server);
    if (issue) throw new SymbolLookupError(`${issue} Use code action=servers with this path for options.`);
    if (id === "angular") {
      const source = extname(resolved).toLowerCase() === ".ts";
      if (action === "references" && source) {
        if (!this.typescript) throw new SymbolLookupError("Angular references need workspace TypeScript to locate the declaration.");
      } else if (action !== "diagnostics" || source) {
        throw new SymbolLookupError("Angular supports diagnostics for HTML templates and references from TypeScript declarations. Omit server for other lookups.");
      }
    }
    if (server.definitionOnly && action !== "definition") {
      throw new SymbolLookupError("Ansible supports code action=definition with path, line, and column. Outlines, references, and diagnostics are unavailable.");
    }
    if (action === "definition" && (!server.definitionOnly || !Number.isSafeInteger(line) || !Number.isSafeInteger(column) || line < 1 || column < 1)) {
      throw new SymbolLookupError("Use server=ansible and pass the 1-based line and column of an Ansible module name.");
    }
    if (action === "references" && server.referencesUnavailable) {
      throw new SymbolLookupError(`The ${server.label} server does not provide reliable references here. Use grep for text.`);
    }
    if (action === "diagnostics" && server.diagnosticsUnavailable) {
      throw new SymbolLookupError(`The ${server.label} server does not provide reliable diagnostics here. Use the project's validation command.`);
    }
    if (["rename", "fixes", "fix"].includes(action) && (server.byteColumns || server.diskUtf32Navigation)) {
      throw new SymbolLookupError(`ARMETIQ cannot apply ${server.label} edits safely. Use edit.`);
    }
    if (!inside(this.cwd, resolved)) throw new SymbolLookupError("Pass a source file inside the workspace.");
    const file = await realpath(resolved);
    const workspace = await realpath(this.cwd);
    if (!inside(workspace, file)) throw new SymbolLookupError("Pass a source file inside the workspace.");
    checkWorkspacePath(file);
    const angular = id === "angular";
    const language = angular && action === "diagnostics" ? "html" : server.language ?? id;
    const root = serverProject(id, workspace, file);
    if (!root) throw new SymbolLookupError(projectSetupIssue(id));
    if (id === "csharp" && ["references", "diagnostics"].includes(action) && !hasSolution(root)) {
      throw new SymbolLookupError("Roslyn needs a solution (.sln or .slnx) containing the project for reliable references and diagnostics.");
    }
    const key = `${id}:${root}`;
    // Bulk change analysis may reuse open documents but must never launch a fleet of servers.
    if (action === "graphSymbols" || (action === "graphTrace" && server.unity)) {
      const project = this.projects.get(key);
      if (!project || project.client.closed) throw new SymbolLookupError(`Open this project with code first to use ${server.label}.`);
      return this.query(project, language, file, workspace, { action, symbol }, signal);
    }
    await this.authorize(key, server, root, approve, signal);
    if (server.unity) await ensureUnitySolution(server, root, signal);
    if (this.closed) throw new SymbolLookupError("The language-server session is closed.");
    signal?.throwIfAborted();
    // An unversioned push can belong to an older edit. ccls changes its column units
    // when a buffer differs from its disk index, so give it a fresh session too.
    if (server.diskUtf32Navigation && traceProjects) {
      // Hierarchy items are opaque and must stay on the connection that prepared them.
      if (!traceProjects.has(key)) traceProjects.set(key, new OpenProject(this.prepare(server, root, workspace), root));
      return this.query(traceProjects.get(key), language, file, workspace, { action, symbol }, signal);
    }
    if (server.diskUtf32Navigation || (action === "diagnostics" && server.unversionedDiagnostics)) {
      const project = new OpenProject(this.prepare(server, root, workspace), root);
      try {
        return await this.query(project, language, file, workspace, { action, symbol, skip, newName }, signal);
      } finally {
        project.client.close();
      }
    }
    let project = this.projects.get(key);
    if (!project || project.client.closed) {
      project = new OpenProject(this.prepare(server, root, workspace), root);
      this.projects.set(key, project);
    }
    return this.query(project, language, file, workspace, { action, symbol, line, column, skip, newName }, signal);
  }

  async query(project, language, file, workspace, { action, symbol, line, column, skip, newName }, signal) {
    const document = await project.open(file, language, signal);
    const { uri, capabilities, lines, version } = document;
    if (action === "definition") return this.definition(project, document, line, column, signal);
    if (action === "references" && !capabilities.referencesProvider) {
      throw new SymbolLookupError(`The ${project.server.label} server does not provide semantic references. Use grep for text.`);
    }
    if (!fileActions.has(action) && !project.server.referencesFromTypescript && !capabilities.documentSymbolProvider) {
      throw new SymbolLookupError(`The ${project.server.label} server does not provide document symbols. Use read or grep.`);
    }
    if (language === "rust") {
      await project.waitFor(() => project.status?.quiescent, signal, "rust-analyzer is still loading the project. Retry or use read or grep.");
      if (project.status.health === "error") throw new Error(project.status.message || "rust-analyzer could not load the project.");
    }
    if (project.server.readyNotification && indexedActions.has(action)) {
      await project.waitFor(() => project.indexReady, signal, `${project.server.label} is still indexing. Retry or use grep.`);
    }
    if ((project.server.waitForDocumentAnalysis && action !== "diagnostics") || (project.server.analyzeBeforeReferences && indexedActions.has(action) && action !== "diagnostics")) {
      // These servers publish diagnostics after indexing the opened file.
      await project.diagnostics(file, version, signal);
    }
    if (project.server.activeFileNotification) project.client.notify(project.server.activeFileNotification, { uri });
    if (project.server.diagnosticBarrier && (action === "diagnostics" || action === "references")) {
      await project.client.request(project.server.diagnosticBarrier, { uri, version }, signal);
      if (project.files.get(fileKey(file))?.version !== version) {
        throw new SymbolLookupError("The file changed during analysis. Retry with the current version.");
      }
    }
    if (action === "diagnostics") {
      const diagnostics = await project.diagnosticItems(document, file, signal);
      if (project.files.get(fileKey(file))?.version !== version || !Array.isArray(diagnostics)) {
        throw new SymbolLookupError("No fresh diagnostics are available. Retry or run the project checks.");
      }
      const rows = diagnostics.slice(0, pageSize).map(({ range, severity, code, message }) => {
        const { line, character } = range.start;
        const column = project.server.byteColumns ? utf16Column(lines[line], character, true) : character;
        return `${this.label(file)}:${line + 1}:${column + 1} ${["", "error", "warning", "info", "hint"][severity] || "diagnostic"}${code === undefined ? "" : ` ${code}`}: ${String(message).slice(0, 400)}`;
      });
      const note = language === "rust" ? "\nThese are rust-analyzer diagnostics; cargo check was not run." : "";
      if (!rows.length) return `No language-server diagnostics for ${this.label(file)}.${note}`;
      if (diagnostics.length > pageSize) rows.push("[Showing first 50 diagnostics.]");
      return `${diagnostics.length} diagnostics\n${rows.join("\n")}${note}`;
    }
    if (action === "fixes" || action === "fix") return { actions: await lspCodeActions(project, document, file, signal) };
    const navigate = (method, params) => this.navigationRequest(
      () => project.client.request(method, { textDocument: { uri }, ...params }, signal), project.server, signal,
    );
    if (project.server.referencesFromTypescript) {
      const { start } = await this.typescript.locate(symbol, this.label(file), signal);
      return this.references(navigate, { line: start.line - 1, character: start.offset - 1 }, project, workspace, skip, language, signal);
    }
    const rows = await reuseCodeEvidence(() => [project, "documentSymbol", uri, version], signal,
      async () => flatten(await navigate("textDocument/documentSymbol"), language));
    const location = (row) => `${row.kind} ${row.names.join(".")} ${this.label(file)}:${row.position.line + 1}`;
    if (action === "graphSymbols") return { rows, lines };
    if (action === "outline" || action === "find") {
      const found = action === "outline" ? rows : rows.filter((row) => row.names.join(".").toLowerCase().includes(symbol.toLowerCase()));
      const shown = found.slice(0, pageSize).map(location);
      if (found.length > pageSize) shown.push(`[Showing first ${pageSize} of ${found.length} symbols.]`);
      return shown.join("\n") || "No symbols found in this file.";
    }
    let exact = rows.filter((row) => row.names.join(".") === symbol);
    if (!exact.length) exact = rows.filter((row) => row.name === symbol);
    if (!exact.length && language === "csharp") {
      // Roslyn names members with their signature, such as "Move(float) : void".
      const bare = (name) => name.replace(/\s*[(:].*$/, "");
      exact = rows.filter(({ name, names }) => [bare(name), [...names.slice(0, -1), bare(name)].join(".")].includes(symbol));
    }
    if (!exact.length && language === "terraform") {
      exact = rows.filter(({ name }) => /"([^"]+)"$/.exec(name)?.[1] === symbol);
    } else if (!exact.length && language === "nextflow") {
      exact = rows.filter(({ name }) => name.replace(/^(?:process|workflow|function) /, "") === symbol);
    }
    if (exact.length !== 1) {
      throw new SymbolLookupError(exact.length ? `${symbol} is ambiguous. Use the full name from the outline:\n${exact.slice(0, 10).map(location).join("\n")}`
        : `No exact symbol ${symbol} in ${this.label(file)}. Use code action=outline or grep for text.`);
    }
    const [{ name, position, range }] = exact;
    if (action === "body") {
      if (!range) throw new SymbolLookupError(`The language server returned a location only. Use read path=${this.label(file)} offset=${position.line + 1}.`);
      const first = range.start.line + 1;
      const last = Math.min(lines.length, Math.max(first, range.end.line + (range.end.character > 0 ? 1 : 0)));
      return `${this.label(file)}:${first}-${last}\n${extract(lines, range, project.server)}`;
    }
    if (language === "html" && lines[position.line]?.[position.character] === "<") {
      throw new SymbolLookupError("The HTML server only finds references in embedded CSS or JavaScript, not HTML tags.");
    }
    let selection = position;
    if (project.server.locateDeclarationName || ["fortran", "elm", "groovy"].includes(language)) {
      // These servers can point to the first column instead of the declaration name.
      const identifiers = [...(lines[position.line] ?? "").matchAll(/[A-Za-z_]\w*/g)]
        .filter(([word]) => language === "fortran" ? word.toLowerCase() === name.toLowerCase() : word === name);
      if (identifiers.length !== 1) throw new SymbolLookupError("Could not locate the declaration name on its reported line. Use grep for text.");
      selection = { ...position, character: identifiers[0].index };
    }
    if (action === "graphTrace") {
      const items = await prepareHierarchy(project, document, navigate, selection, signal);
      return { project, items };
    }
    if (action !== "references") {
      return lspSymbolAction(action, { project, document, navigate, position: selection, workspace, newName, signal });
    }
    const referenceRequest = project.vue ? () => project.vue.references(file, selection, signal) : navigate;
    return this.references(referenceRequest, selection, project, workspace, skip, language, signal);
  }

  async definition(project, { uri, lines, capabilities }, line, column, signal) {
    if (!capabilities.definitionProvider) throw new SymbolLookupError("Ansible did not advertise definition lookup.");
    if (line > lines.length || column > lines[line - 1].length) throw new SymbolLookupError("Pass a line and column within the module name.");
    const result = await project.client.request("textDocument/definition", {
      textDocument: { uri }, position: { line: line - 1, character: column - 1 },
    }, signal);
    const locations = locationsOf(Array.isArray(result) ? result : result ? [result] : [], project);
    return locations.slice(0, pageSize).map(({ file, position }) =>
      `${file}:${position.line + 1}:${position.character + 1}`).join("\n") || "No Ansible definition found.";
  }

  async references(navigate, position, project, workspace, skip, language, signal) {
    const barrier = project.server.referencesBarrier;
    if (barrier) await project.client.request(barrier.method, barrier.params, signal);
    const refs = await navigate("textDocument/references", { position, context: { includeDeclaration: true } });
    const locations = locationsOf(refs, project, workspace).filter(({ file }) => !workspacePathProblem(file));
    const page = locations.slice(skip, skip + pageSize);
    const text = await referenceLabels(page, project, workspace, (file) => this.label(file), signal);
    if (skip + pageSize < locations.length) text.push(`[Use skip=${skip + pageSize} for more.]`);
    const note = {
      zig: "ZLS may omit cross-file references when build scripts are disabled.",
      lean4: "Lean may omit cross-file references.",
      r: "R may omit usages in scripts that do not source the defining file.",
    }[language] ?? project.server.referencesNote;
    return [`${locations.length} workspace references (including declaration if returned)`, ...text, ...(note ? [note] : [])].join("\n");
  }

  async navigationRequest(request, server, signal) {
    const deadline = Date.now() + 15_000;
    for (;;) {
      try {
        return await request();
      } catch (error) {
        // Some servers advertise handlers before their workspace index is ready.
        if (server.loadingErrorCode === undefined || error?.code !== server.loadingErrorCode) throw error;
        if (Date.now() >= deadline) throw new SymbolLookupError(`${server.label} is still indexing. Retry or use read or grep.`);
        await delay(250, undefined, { signal });
      }
    }
  }
}
