import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import { test } from "node:test";
import { registerProcessStatus } from "../src-tauri/src/process-status.js";

let tool;
registerProcessStatus({ registerTool(definition) { tool = definition; } });

const check = (input, signal) => tool.execute("status", input, signal);

test("rejects ambiguous targets, remote hosts, and invalid numbers before lookup", async () => {
  for (const input of [
    {},
    { pid: 1, port: 80 },
    { port: 80, host: "localhost" },
    { pid: "1" },
    { pid: -1 },
    { pid: 2_147_483_648 },
    { port: 0 },
    { port: 65_536 },
    { port: 80.5 },
  ]) {
    await assert.rejects(check(input), /Provide exactly one positive process ID/);
  }
  assert.deepEqual((await check({ port: 65_535 }, AbortSignal.abort())).details, {
    port: 65_535,
    state: "cancelled",
  });
});

test("identifies its own process and distinguishes a missing PID", {
  skip: !["win32", "linux", "darwin"].includes(process.platform),
  timeout: 15_000,
}, async () => {
  const [present, absent] = await Promise.all([
    check({ pid: process.pid }),
    check({ pid: 2_147_483_647 }),
  ]);
  assert.equal(present.details.pid, process.pid);
  assert.equal(present.details.state, "running");
  assert.ok(present.details.name);
  assert.deepEqual(absent.details, { pid: 2_147_483_647, state: "no_such_pid" });
});

test("finds the owner of its Windows TCP listener and detects when it is closed", {
  skip: process.platform !== "win32",
  timeout: 25_000,
}, async () => {
  const server = createServer().listen(0, "::");
  try {
    await once(server, "listening");
    const { port } = server.address();
    const open = await check({ port });
    assert.equal(open.details.port, port);
    assert.equal(open.details.state, "listening");
    assert.equal(open.details.pid, process.pid);
    assert.ok(open.details.name);

    server.close();
    await once(server, "close");
    assert.deepEqual((await check({ port })).details, { port, state: "no_listener" });
  } finally {
    if (server.listening) server.close();
  }
});
