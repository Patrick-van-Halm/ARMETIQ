import { randomBytes } from "node:crypto";
import { createServer } from "node:http";

const MAX_BODY = 64 * 1024 * 1024;
// Claude Code runs a tool concurrently only when it is marked read-only, and otherwise sends each
// call's request after the previous one is answered, so parallel lookups reach Pi one turn at a time.
// `code` is left out: it can apply renames and fixes.
const readOnly = new Set(["read", "grep", "find", "ls", "read_skill", "read_session", "mcp_output", "pi_docs",
  "web_fetch", "web_search", "instructions_audit", "api_contracts", "project_info", "git"]);

// Serves Pi's tools to ACP agents as a local MCP server (streamable HTTP, JSON responses only).
// Each ACP session gets its own route, and every request must carry this server's secret.
export class AcpToolServer {
  token = randomBytes(32).toString("hex");
  routes = new Map();

  async start() {
    if (this.server) return;
    this.server = createServer((request, response) => this.handle(request, response));
    await new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(0, "127.0.0.1", resolve);
    });
    this.server.unref();
  }

  // `route.tools` lists Pi's tools; `route.call(message, reply)` handles a tools/call request.
  add(route) {
    const key = randomBytes(16).toString("hex");
    this.routes.set(key, route);
    return {
      type: "http",
      name: "pi",
      url: `http://127.0.0.1:${this.server.address().port}/mcp/${key}`,
      headers: [{ name: "Authorization", value: `Bearer ${this.token}` }],
      remove: () => this.routes.delete(key),
    };
  }

  handle(request, response) {
    const key = request.url?.match(/^\/mcp\/([0-9a-f]{32})$/)?.[1];
    const route = key && this.routes.get(key);
    if (!route || request.headers.authorization !== `Bearer ${this.token}`) {
      response.writeHead(404).end();
      return;
    }
    if (request.method === "DELETE") {
      response.writeHead(200).end();
      return;
    }
    if (request.method !== "POST") {
      response.writeHead(405, { Allow: "POST, DELETE" }).end();
      return;
    }
    let body = "";
    let size = 0;
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) request.destroy();
      else body += chunk;
    });
    request.on("end", () => {
      let message;
      try {
        message = JSON.parse(body);
      } catch {
        response.writeHead(400).end();
        return;
      }
      // Notifications and batches need no answer from Pi.
      if (Array.isArray(message) || message.id === undefined) {
        response.writeHead(202).end();
        return;
      }
      let answered = false;
      const send = (payload) => {
        if (answered || response.destroyed) return;
        answered = true;
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, ...payload }));
      };
      const reply = (result) => send({ result });
      // The agent can give up on a long tool call; Pi's run then has nobody to report to.
      response.on("close", () => { answered = true; });
      if (message.method === "initialize") {
        reply({
          protocolVersion: message.params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "armetiq-pi", version: "1.0.0" },
        });
      } else if (message.method === "tools/list") {
        reply({
          tools: route.tools.map(({ name, description, parameters }) => ({
            name, description, inputSchema: parameters, ...(readOnly.has(name) ? { annotations: { readOnlyHint: true } } : {}),
          })),
        });
      } else if (message.method === "tools/call") route.call(message, reply);
      else if (message.method === "ping") reply({});
      else send({ error: { code: -32601, message: "Not supported." } });
    });
  }

  close() {
    this.server?.close();
    this.routes.clear();
  }
}
