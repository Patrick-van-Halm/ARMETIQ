import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

// A client connection to one Agent Client Protocol (ACP) agent process over stdio.
// It knows the protocol only; what a provider does with an agent lives in acp-provider.js.
export class AcpConnection {
  nextId = 1;
  pending = new Map();
  listeners = new Map();
  closed = false;
  stderr = "";

  constructor({ command, args, env, cwd }) {
    this.child = spawn(command, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    this.child.on("error", () => this.close());
    this.child.on("close", () => this.close());
    this.child.stdin.on("error", () => this.close());
    this.child.stderr.setEncoding("utf8");
    // Kept only to classify failures. Stderr is never shown because it can contain secrets.
    this.child.stderr.on("data", (chunk) => { this.stderr = (this.stderr + chunk).slice(-4_000); });
    createInterface({ input: this.child.stdout, crlfDelay: Infinity }).on("line", (line) => this.receive(line));
  }

  // Connects and returns the agent's capabilities. The client offers no file system or terminal:
  // Pi runs every tool itself and serves them to the agent over MCP.
  async initialize() {
    this.info = await this.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: "armetiq", title: "ARMETIQ", version: "1.0.0" },
    });
    return this.info;
  }

  async duringStartup(signal, run) {
    const timeout = AbortSignal.timeout(30_000);
    const startup = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const abort = () => this.close();
    startup.addEventListener("abort", abort, { once: true });
    try {
      startup.throwIfAborted();
      const result = await run();
      startup.throwIfAborted();
      return result;
    } catch (error) {
      if (timeout.aborted && !signal?.aborted) throw new AcpError("The agent timed out while starting.");
      throw error;
    } finally {
      startup.removeEventListener("abort", abort);
    }
  }

  request(method, params) {
    if (this.closed) return Promise.reject(new AcpError("The agent stopped."));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method, params) {
    this.write({ jsonrpc: "2.0", method, params });
  }

  // Session updates are routed by session ID so one agent process can serve several sessions.
  listen(sessionId, listener) {
    this.listeners.set(sessionId, listener);
    return () => this.listeners.delete(sessionId);
  }

  write(message) {
    if (!this.closed) this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  receive(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message.method === undefined) {
      const call = this.pending.get(message.id);
      if (!call) return;
      this.pending.delete(message.id);
      if (message.error) call.reject(new AcpError(message.error.message, message.error.code, message.error.data));
      else call.resolve(message.result);
      return;
    }
    if (message.method === "session/update") {
      this.listeners.get(message.params?.sessionId)?.(message.params.update);
      return;
    }
    if (message.id === undefined) return;
    if (message.method === "session/request_permission") {
      // Pi asks for permission itself before it runs a tool, so the agent never needs to.
      const options = message.params?.options ?? [];
      const allow = options.find((option) => option.kind === "allow_once") ??
        options.find((option) => option.kind?.startsWith("allow"));
      this.write({
        jsonrpc: "2.0",
        id: message.id,
        result: { outcome: allow ? { outcome: "selected", optionId: allow.optionId } : { outcome: "cancelled" } },
      });
      return;
    }
    this.write({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Not supported by ARMETIQ." } });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.child.stdin.end();
      this.child.kill();
    } catch {
      // The process has already exited.
    }
    for (const { reject } of this.pending.values()) reject(new AcpError("The agent stopped."));
    this.pending.clear();
    for (const listener of this.listeners.values()) listener({ sessionUpdate: "_closed" });
    this.listeners.clear();
  }
}

export class AcpError extends Error {
  constructor(message, code, data) {
    super(message || "The agent failed.");
    this.code = code;
    this.data = data;
  }
}
