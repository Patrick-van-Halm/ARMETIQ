import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer as createHttpServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { test } from "node:test";
import { registerWaitFor } from "../src-tauri/src/wait-for.js";

let tool;
registerWaitFor({ registerTool(definition) { tool = definition; } });

async function listen(t, server) {
  await once(server.listen(0, "127.0.0.1"), "listening");
  t.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections?.();
  }));
  return server.address().port;
}

test("reports readiness when a loopback TCP listener accepts a connection", { timeout: 5_000 }, async (t) => {
  const port = await listen(t, createTcpServer((socket) => socket.end()));
  const result = await tool.execute("tcp", { mode: "tcp", port });
  assert.equal(result.details.state, "ready");
  assert.equal(result.details.attempts, 1);
  assert.deepEqual(result.details.lastProbe, { state: "connected" });
  assert(result.details.elapsedMs >= 0);
  assert.deepEqual(JSON.parse(result.content[0].text), result.details);
});

test("retries the same HTTP HEAD path without following a redirect", { timeout: 5_000 }, async (t) => {
  const requests = [];
  const port = await listen(t, createHttpServer((req, res) => {
    requests.push([req.method, req.url]);
    if (requests.length === 1) res.writeHead(302, { Location: "/other" });
    else res.writeHead(204);
    res.end();
  }));

  const { details } = await tool.execute("http", {
    mode: "http", port, path: "/ready", status: 204, timeoutMs: 2_000,
  });
  assert.equal(details.state, "ready");
  assert.equal(details.attempts, 2);
  assert.deepEqual(details.lastProbe, { state: "http_status", status: 204 });
  assert.deepEqual(requests, [["HEAD", "/ready"], ["HEAD", "/ready"]]);
});

test("reports the observed HTTP status on deadline instead of claiming readiness", { timeout: 5_000 }, async (t) => {
  const port = await listen(t, createHttpServer((_, res) => res.writeHead(503).end()));
  const { details } = await tool.execute("timeout", { mode: "http", port, timeoutMs: 500 });
  assert.equal(details.state, "timeout");
  assert.deepEqual(details.lastProbe, { state: "http_status", status: 503 });
  assert(details.elapsedMs >= 490);
});

test("the total deadline closes an HTTP probe that never returns headers", { timeout: 5_000 }, async (t) => {
  const server = createHttpServer();
  const port = await listen(t, server);
  const received = once(server, "request");
  const pending = tool.execute("stall", { mode: "http", port, timeoutMs: 500 });
  const [, response] = await received;
  const disconnected = once(response, "close");
  const { details } = await pending;

  assert.equal(details.state, "timeout");
  assert.equal(details.attempts, 1);
  assert.deepEqual(details.lastProbe, { state: "probe_timeout" });
  await disconnected;
});

test("cancellation closes an in-flight HTTP probe without retrying", { timeout: 5_000 }, async (t) => {
  const controller = new AbortController();
  const server = createHttpServer();
  const port = await listen(t, server);
  const received = once(server, "request");
  const pending = tool.execute("cancel", { mode: "http", port }, controller.signal);
  const [, response] = await received;
  const disconnected = once(response, "close");
  controller.abort();
  const { details } = await pending;

  assert.equal(details.state, "cancelled");
  assert.equal(details.attempts, 1);
  assert.equal(details.lastProbe, null);
  await disconnected;
});

test("rejects input outside a single local probe before making a connection", { timeout: 5_000 }, async (t) => {
  let connections = 0;
  const port = await listen(t, createTcpServer((socket) => {
    connections += 1;
    socket.destroy();
  }));
  const probe = { mode: "http", port };
  for (const [invalid, error] of [
    [{ host: "localhost" }, /Provide only/],
    [{ headers: {} }, /Provide only/],
    [{ path: "http://127.0.0.1/" }, /path/],
    [{ path: "//user:password@localhost/" }, /path/],
    [{ path: "/ready?token=secret" }, /path/],
    [{ path: "/ready\n" }, /path/],
    [{ mode: "tcp", status: 200 }, /HTTP mode/],
    [{ timeoutMs: 60_001 }, /timeoutMs/],
    [{ port: 65_536 }, /port/],
  ]) {
    await assert.rejects(tool.execute("invalid", { ...probe, ...invalid }), error);
  }
  assert.equal(connections, 0);
});
