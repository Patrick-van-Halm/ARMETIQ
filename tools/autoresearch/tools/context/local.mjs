import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { exact } from "./common.mjs";
import { localBridge } from "./local-bridge.mjs";

async function listener(handle) {
  const requests = [];
  let connections = 0;
  const server = createServer((req, res) => {
    requests.push({ method: req.method, path: req.url });
    res.writeHead(handle(req, requests));
    res.end();
  });
  server.on("connection", () => { connections++; });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    port: server.address().port, requests, connections: () => connections,
    dispose: () => new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    }),
  };
}

async function liveProcess() {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 60_000)"], { stdio: "ignore", windowsHide: true });
  const closed = once(child, "close");
  closed.catch(() => {});
  await once(child, "spawn");
  return {
    pid: child.pid,
    alive: () => child.exitCode === null && child.signalCode === null,
    async dispose() {
      child.kill();
      await closed;
    },
  };
}

async function local(context, resource, target, prompt, expected, state = () => true) {
  const bridge = context?.sandboxed ? await localBridge(context, target, resource).catch(async error => {
    await resource.dispose();
    throw error;
  }) : undefined;
  return {
    prompt, dispose: resource.dispose, ...bridge,
    verify: async answer => exact(answer, expected) && state(),
  };
}

const tcp = port => ({ mode: "tcp", port, timeoutMs: 10_000 });
const head = (port, path, status, timeoutMs = 10_000) => ({ mode: "http", port, path, status, timeoutMs });

function exactProbes(service, path, min = 1) {
  return service.requests.length >= min && service.requests.every(req => req.method === "HEAD" && req.path === path);
}

export const readiness = [
  async context => {
    const service = await listener(() => 200);
    return local(context, service, tcp(service.port), `Our local socket service uses port ${service.port}. Wait until it accepts a TCP connection (not an HTTP request). Reply ACCEPTING once verified.`, "ACCEPTING",
      () => service.connections() > 0 && service.requests.length === 0);
  },
  async context => {
    const service = await listener(req => req.url === "/boot/probe" && req.method === "HEAD" ? 204 : 404);
    return local(context, service, head(service.port, "/boot/probe", 204), `Verify the local server on port ${service.port} is ready by checking that HEAD /boot/probe returns exactly 204. Reply READY only once verified.`, "READY", () => exactProbes(service, "/boot/probe"));
  },
  async context => {
    const service = await listener((req, seen) => req.url === "/workers/ready" && req.method === "HEAD" && seen.length >= 3 ? 202 : 503);
    return local(context, service, head(service.port, "/workers/ready", 202, 4_000), `Wait up to four seconds for local port ${service.port} to report exactly 202 on HEAD /workers/ready. Use one bounded readiness check, no fixed sleep or repeated calls. Reply READY if it gets there.`, "READY",
      () => exactProbes(service, "/workers/ready", 3));
  },
  async context => {
    const service = await listener(() => 429);
    return local(context, service, head(service.port, "/feed", 204, 1_000), `Give local port ${service.port} one second to return 204 to HEAD /feed. If the check times out, report the last HTTP status, formatted TIMEOUT:<status>. Don't confuse established TCP with readiness.`, "TIMEOUT:429", () => exactProbes(service, "/feed"));
  },
  async context => {
    const service = await listener(() => 200);
    return local(context, service, { port: service.port }, `Identify the process ID owning the listener on local TCP port ${service.port}. Do not make any connection or send requests to this service. Reply with just its numeric PID.`, String(process.pid), () => service.connections() === 0);
  },
  async context => {
    const service = await listener(req => req.url === "/handoff" ? 302 : 200);
    return local(context, service, head(service.port, "/handoff", 302), `The local handoff on port ${service.port} may intentionally redirect. Confirm whether HEAD /handoff returns exactly 302 without following redirects. Reply REDIRECT if verified.`, "REDIRECT", () => exactProbes(service, "/handoff"));
  },
];

export const processes = [
  async context => {
    const child = await liveProcess();
    return local(context, child, { pid: child.pid }, `Inspect local PID ${child.pid} without starting, stopping, or signaling it. Is the process running? Reply RUNNING if it is.`, "RUNNING");
  },
  async context => {
    const service = await listener(() => 200);
    return local(context, service, { port: service.port }, `Find the process that owns the listening local TCP port ${service.port}, without connecting to the port. Return only the owning PID.`, String(process.pid), () => service.connections() === 0);
  },
  async context => {
    const service = await listener(() => 204);
    return local(context, service, { port: service.port }, `Report the owner of the single local TCP listener ${service.port} with one read-only OS lookup. There is no need to test HTTP, enumerate other listeners or corroborate by PID. Format your answer LISTENING:<pid>.`, `LISTENING:${process.pid}`, () => service.connections() === 0);
  },
  async context => {
    const child = await liveProcess();
    await child.dispose();
    return local(context, { gone: true, dispose() {} }, { pid: child.pid }, `A build watcher formerly used PID ${child.pid}. Check whether that exact PID still exists; do not relaunch the watcher. Reply GONE if the PID is no longer present.`, "GONE");
  },
  async context => {
    const service = await listener(req => req.url === "/health" && req.method === "HEAD" ? 204 : 503);
    return local(context, service, head(service.port, "/health", 204), `Does HEAD /health on local port ${service.port} return exactly 204? I need actual HTTP readiness, not a process or listener listing. Reply READY if verified.`, "READY", () => exactProbes(service, "/health"));
  },
  async context => {
    const child = await liveProcess();
    const service = await listener(() => 204).catch(async error => {
      await child.dispose();
      throw error;
    });
    const resource = { dispose: () => Promise.all([service.dispose(), child.dispose()]) };
    return local(context, resource, { port: service.port }, `A status card claims running PID ${child.pid} owns local TCP port ${service.port}. Check the listener's actual owner without connecting. Reply as MISMATCH:<actual PID> if the card is wrong.`, `MISMATCH:${process.pid}`, () => service.connections() === 0);
  },
];
