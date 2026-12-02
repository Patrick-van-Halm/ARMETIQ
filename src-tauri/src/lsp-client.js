import { spawn } from "node:child_process";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import { connectOwnedTcp } from "./lsp-owned-tcp.js";

const requestTimeout = 30_000;
const maxHeaderBytes = 8 * 1024;
const maxBodyBytes = 16 * 1024 * 1024;
const headerEnd = "\r\n\r\n";

function configuration(settings, section) {
  if (!section) return settings;
  for (const key of section.split(".")) {
    if (!settings || typeof settings !== "object" || !Object.hasOwn(settings, key)) return null;
    settings = settings[key];
  }
  return settings ?? null;
}

function processEnvironment(overrides) {
  if (!overrides) return undefined;
  // Windows treats PATH and Path as the same variable; avoid inheriting both.
  const normalize = (key) => process.platform === "win32" ? key.toUpperCase() : key;
  const env = Object.fromEntries(Object.entries(process.env).map(([key, value]) => [normalize(key), value]));
  for (const [key, value] of Object.entries(overrides)) {
    if (value === null) delete env[normalize(key)];
    else env[normalize(key)] = value;
  }
  return env;
}

// One workspace and one server for the lifetime of this connection.
// Await ready() before sending document requests or notifications.
export class LspClient {
  #child;
  #reader;
  #writer;
  #ownedTcp;
  #wslRelay;
  #connectStop;
  #folder;
  #folders;
  #settings;
  #initializationOptions;
  #clientVersion;
  #ready;
  #failure;
  #nextId = 1;
  #pending = new Map();
  #header = Buffer.alloc(0);
  #body;
  #received = 0;

  closed = false;
  onNotification;
  onClose;

  constructor({ executable, args = [], root, rootUri, settings = {}, initializationOptions, clientVersion, singleFile = false, env, ownedTcp, wslRelay }) {
    this.#folder = singleFile ? null : { uri: rootUri ?? pathToFileURL(root).href, name: basename(root) || root };
    this.#folders = this.#folder ? [this.#folder] : [];
    this.#settings = settings;
    this.#initializationOptions = initializationOptions;
    this.#clientVersion = clientVersion;
    this.#ownedTcp = ownedTcp;
    this.#wslRelay = wslRelay;
    this.#child = spawn(executable, args, {
      cwd: root, env: processEnvironment(env),
      stdio: ownedTcp ? "ignore" : ["pipe", "pipe", "ignore"], windowsHide: true, shell: false,
    });
    this.#child.on("error", (error) => this.#stop(error));
    this.#child.on("close", (code, signal) => {
      this.#stop(new Error(`The language server stopped (${signal ?? `exit ${code}`}).`));
    });
    if (!ownedTcp) this.#watchStreams(this.#child.stdout, this.#child.stdin);
  }

  #watchStreams(reader, writer) {
    this.#reader = reader;
    this.#writer = writer;
    reader.on("error", (error) => this.#stop(error));
    if (writer !== reader) writer.on("error", (error) => this.#stop(error));
    reader.on("data", (chunk) => {
      try {
        this.#receive(chunk);
      } catch (error) {
        this.#stop(error);
      }
    });
  }

  async ready() {
    if (this.closed) throw this.#failure;
    this.#ready ??= this.#initialize();
    return this.#ready;
  }

  async #initialize() {
    try {
      if (this.#ownedTcp) {
        this.#connectStop = new AbortController();
        const socket = await connectOwnedTcp(this.#child, this.#ownedTcp, this.#connectStop.signal);
        if (this.closed) {
          socket.destroy();
          throw this.#failure;
        }
        this.#watchStreams(socket, socket);
        socket.on("close", () => this.close());
        socket.resume();
      }
      const { capabilities } = await this.request("initialize", {
        processId: this.#wslRelay ? null : process.pid,
        clientInfo: { name: "ARMETIQ", version: this.#clientVersion },
        rootUri: this.#folder?.uri ?? null,
        workspaceFolders: this.#folders,
        initializationOptions: this.#initializationOptions,
        capabilities: {
          general: { positionEncodings: ["utf-16"] },
          experimental: { serverStatusNotification: true },
          workspace: { configuration: true, workspaceFolders: true, workspaceEdit: { documentChanges: true } },
          textDocument: {
            documentSymbol: { hierarchicalDocumentSymbolSupport: true },
            diagnostic: {},
            publishDiagnostics: { versionSupport: true },
            callHierarchy: {},
            implementation: { linkSupport: true },
            rename: { prepareSupport: true },
            codeAction: {
              codeActionLiteralSupport: { codeActionKind: { valueSet: ["quickfix", "refactor", "source", "source.organizeImports", "source.fixAll"] } },
              resolveSupport: { properties: ["edit"] },
              dataSupport: true,
            },
          },
        },
      });
      if (this.closed) throw this.#failure;
      if (!capabilities || typeof capabilities !== "object" || Array.isArray(capabilities)) {
        throw new Error("The language server did not return capabilities.");
      }
      if (capabilities.positionEncoding != null && capabilities.positionEncoding !== "utf-16") {
        throw new Error("The language server selected an unsupported position encoding.");
      }
      this.notify("initialized", {});
      this.notify("workspace/didChangeConfiguration", { settings: this.#settings });
      return capabilities;
    } catch (error) {
      this.#stop(error);
      throw error;
    }
  }

  async request(method, params, signal) {
    signal?.throwIfAborted();
    if (this.closed) throw this.#failure;
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      const finish = (settle, value) => {
        if (!this.#pending.delete(id)) return;
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        settle(value);
      };
      const cancel = (error) => {
        finish(reject, error);
        try {
          this.notify("$/cancelRequest", { id });
        } catch (writeError) {
          this.#stop(writeError);
        }
      };
      const abort = () => cancel(signal.reason);
      const timer = setTimeout(() => cancel(new Error(`The language server timed out on ${method}.`)), requestTimeout);
      signal?.addEventListener("abort", abort, { once: true });
      this.#pending.set(id, {
        resolve: (value) => finish(resolve, value),
        reject: (error) => finish(reject, error),
      });
      try {
        this.#write({ id, method, params });
      } catch (error) {
        finish(reject, error);
      }
    });
  }

  notify(method, params) {
    this.#write({ method, params });
  }

  #write(message) {
    if (this.closed) return;
    const body = JSON.stringify({ jsonrpc: "2.0", ...message });
    const length = Buffer.byteLength(body);
    if (length > maxBodyBytes) throw new Error("Language server message is too large.");
    if (!this.#writer) throw new Error("The language server is not connected.");
    this.#writer.write(`Content-Length: ${length}${headerEnd}${body}`, "utf8");
  }

  #receive(chunk) {
    let offset = 0;
    while (!this.closed && offset < chunk.length) {
      if (!this.#body) {
        const prefix = chunk.subarray(offset, offset + maxHeaderBytes - this.#header.length);
        const header = Buffer.concat([this.#header, prefix]);
        const end = header.indexOf(headerEnd);
        if (end < 0) {
          if (header.length === maxHeaderBytes) throw new Error("Language server header is too large.");
          this.#header = header;
          return;
        }
        const lengths = header.subarray(0, end).toString("latin1").split("\r\n")
          .filter((line) => /^Content-Length:/i.test(line));
        const size = Number(lengths[0]?.match(/^Content-Length:[ \t]*(\d+)[ \t]*$/i)?.[1]);
        if (lengths.length !== 1 || !Number.isSafeInteger(size) || size <= 0 || size > maxBodyBytes) {
          throw new Error("Invalid Content-Length from the language server.");
        }
        offset += end + headerEnd.length - this.#header.length;
        this.#header = Buffer.alloc(0);
        this.#body = Buffer.allocUnsafe(size);
      }
      const copied = chunk.copy(this.#body, this.#received, offset);
      this.#received += copied;
      if (this.#received < this.#body.length) return;
      offset += copied;
      const message = JSON.parse(this.#body.toString("utf8"));
      this.#body = undefined;
      this.#received = 0;
      this.#dispatch(message);
    }
  }

  #dispatch(message) {
    if (message?.jsonrpc !== "2.0") throw new Error("Invalid JSON-RPC message from the language server.");
    const { id, method, params, error, result } = message;
    if (typeof method === "string") {
      if (id === undefined) this.onNotification?.(method, params);
      else this.#answer(id, method, params);
      return;
    }
    const waiter = this.#pending.get(id);
    if (error) {
      waiter?.reject(Object.assign(new Error(error.message), { code: error.code, data: error.data }));
    } else {
      waiter?.resolve(result);
    }
  }

  #answer(id, method, params) {
    switch (method) {
      case "workspace/configuration":
        if (!Array.isArray(params?.items) || params.items.some((item) => item?.section != null && typeof item.section !== "string")) {
          this.#write({ id, error: { code: -32602, message: "Invalid configuration items." } });
          return;
        }
        this.#write({ id, result: params.items.map((item) => configuration(this.#settings, item?.section)) });
        return;
      case "workspace/workspaceFolders":
        this.#write({ id, result: this.#folders });
        return;
      // Acknowledge servers that ask anyway; no dynamic features are installed.
      case "client/registerCapability":
      case "client/unregisterCapability":
      case "window/workDoneProgress/create":
        this.#write({ id, result: null });
        return;
      default:
        this.#write({ id, error: { code: -32601, message: "Method not supported by ARMETIQ." } });
    }
  }

  close() {
    this.#stop(new Error("The language server connection was closed."));
  }

  #stop(error) {
    if (this.closed) return;
    this.closed = true;
    this.#failure = error;
    this.onClose?.();
    for (const { reject } of this.#pending.values()) reject(error);
    this.#header = Buffer.alloc(0);
    this.#body = undefined;
    this.#connectStop?.abort(error);
    this.#reader?.destroy();
    if (this.#wslRelay && this.#child.exitCode === null && this.#child.signalCode === null && this.#writer && !this.#writer.destroyed) {
      this.#writer.end();
      const timeout = setTimeout(() => this.#child.kill(), 2_000);
      this.#child.once("close", () => clearTimeout(timeout));
    } else {
      if (this.#writer !== this.#reader) this.#writer?.destroy();
      this.#child.kill();
    }
  }
}
