import { EventEmitter, once } from "node:events";
import { readFile, stat } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { SymbolLookupError } from "./code-navigation.js";
import { LspClient } from "./lsp-client.js";
import { manifestFiles } from "./lsp-roots.js";
import { documentLanguage } from "./lsp-servers.js";
import { VueCompanion } from "./lsp-vue.js";

const maxFiles = 16;
const maxFileBytes = 2 * 1024 * 1024;
export const fileKey = (file) => process.platform === "win32" ? file.replace(/^([A-Z]):/, (drive) => drive.toLowerCase()) : file;

export class OpenProject {
  events = new EventEmitter();
  files = new Map();
  version = 0;

  constructor(server, root) {
    this.server = server;
    this.root = root;
    this.client = new LspClient({ ...server, root: server.launchRoot ?? root });
    if (server.vueCompanion) {
      this.vue = new VueCompanion(server, root, this.client);
      this.client.onClose = () => this.vue.close();
    }
    this.client.onNotification = (method, params) => {
      if (this.vue && method === "tsserver/request") {
        this.vue.relay(params).catch(() => this.client.close());
      } else if (method === this.server.readyNotification) {
        const { readyType, readyMessagePrefix } = this.server;
        if ((!readyType || params?.type === readyType) &&
          (!readyMessagePrefix || (typeof params?.message === "string" && params.message.startsWith(readyMessagePrefix)))) this.indexReady = true;
      } else if (method === "experimental/serverStatus") this.status = params;
      else if (method === "textDocument/publishDiagnostics") {
        if (!params?.uri?.startsWith("file:")) return;
        const path = this.filePath(params.uri);
        const file = path && this.files.get(fileKey(path));
        const unversioned = this.server.unversionedDiagnostics && params.version == null;
        if (!file || (!unversioned && params.version !== file.version) || !Array.isArray(params.diagnostics)) return;
        file.diagnostics = params.diagnostics;
      } else return;
      this.events.emit("update");
    };
  }

  filePath(uri) {
    return this.server.fromUri ? this.server.fromUri(uri) : fileURLToPath(uri);
  }

  async waitFor(predicate, signal, message) {
    const timer = AbortSignal.timeout(25_000);
    const stop = signal ? AbortSignal.any([signal, timer]) : timer;
    while (!predicate()) {
      try {
        await once(this.events, "update", { signal: stop });
      } catch (error) {
        signal?.throwIfAborted();
        if (timer.aborted) throw new Error(message);
        throw error;
      }
    }
  }

  async diagnostics(file, version, signal) {
    const snapshot = () => this.files.get(fileKey(file));
    await this.waitFor(() => snapshot()?.version !== version || snapshot()?.diagnostics !== undefined,
      signal, "No fresh diagnostics arrived; the file was not verified.");
    return snapshot()?.diagnostics;
  }

  async diagnosticItems({ uri, version, capabilities }, file, signal) {
    const method = this.server.versionedDiagnosticMethod;
    if (method) {
      const report = await this.client.request(method, { textDocument: { uri } }, signal);
      return report?.version === version ? report.diagnostics : undefined;
    }
    if (capabilities.diagnosticProvider) {
      const report = await this.client.request("textDocument/diagnostic", {
        textDocument: { uri }, identifier: capabilities.diagnosticProvider.identifier,
      }, signal);
      return report?.items;
    }
    const diagnostics = await this.diagnostics(file, version, signal);
    if (this.server.templateOwnerMethod && diagnostics?.length === 0) {
      const owners = await this.client.request(this.server.templateOwnerMethod, { textDocument: { uri } }, signal);
      if (!Array.isArray(owners) || !owners.length) {
        throw new SymbolLookupError("Angular could not associate this file with a component. The template was not verified.");
      }
    }
    return diagnostics;
  }

  open(file, language, signal) {
    if (!this.vue) return this.openDocument(file, language, signal);
    // Keep the TypeScript companion's snapshot in step with LSP document versions.
    const opening = (this.vueOpen ?? Promise.resolve()).then(() => this.openDocument(file, language, signal));
    this.vueOpen = opening.catch(() => undefined);
    return opening;
  }

  async openDocument(file, language, signal) {
    signal?.throwIfAborted();
    if ((await stat(file)).size > maxFileBytes) throw new SymbolLookupError("File exceeds the 2 MiB language-server limit. Use read or grep.");
    const text = await readFile(file, { encoding: "utf8", signal });
    const capabilities = await this.client.ready();
    if (this.server.readyType) {
      await this.waitFor(() => this.indexReady, signal, `${this.server.label} is still loading. Retry or use read or grep.`);
    }
    if (language === "fsharp") {
      this.projectLoad ??= this.client.request("fsharp/workspaceLoad", {
        textDocuments: manifestFiles(this.root, ".fsproj").map((project) => ({ uri: pathToFileURL(project).href })),
      }, signal).catch((error) => {
        this.projectLoad = undefined;
        throw error;
      });
      await this.projectLoad;
    }
    signal?.throwIfAborted();
    if (!this.configured && this.server.setupNotification) this.client.notify(this.server.setupNotification, {});
    this.configured = true;
    const uri = this.server.toUri ? this.server.toUri(file) : pathToFileURL(file).href;
    const key = fileKey(file);
    const prior = this.files.get(key);
    if (prior?.text === text) return { ...prior, capabilities };
    if (!prior && this.files.size >= maxFiles) {
      const oldest = this.files.keys().next().value;
      const document = this.files.get(oldest);
      this.client.notify("textDocument/didClose", { textDocument: { uri: document.uri } });
      this.vue?.closeFile(this.filePath(document.uri));
      this.files.delete(oldest);
    }
    const snapshot = { uri, version: ++this.version, text, lines: text.split(/\r\n|\r|\n/) };
    if (this.vue) await this.vue.open(file, text, signal);
    this.files.set(key, snapshot);
    const textDocument = { uri, version: snapshot.version };
    if (prior) {
      const sync = capabilities.textDocumentSync;
      const incremental = !this.server.byteColumns && (typeof sync === "number" ? sync : sync?.change) === 2;
      const range = incremental ? {
        start: { line: 0, character: 0 },
        end: { line: prior.lines.length - 1, character: prior.lines.at(-1).length },
      } : undefined;
      this.client.notify("textDocument/didChange", { textDocument, contentChanges: [{ range, text }] });
    } else {
      this.client.notify("textDocument/didOpen", { textDocument: { ...textDocument, languageId: this.server.documentLanguageId ?? documentLanguage(language, file), text } });
    }
    return { ...snapshot, capabilities };
  }
}
