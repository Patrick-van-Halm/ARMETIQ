import { request } from "node:http";
import { createConnection } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

import { exposure } from "./tool-exposure.js";

const host = "127.0.0.1";
const defaultTimeout = 10_000;
const maxTimeout = 60_000;
const probeTimeout = 1_000;
const interval = 250;
const maxPathLength = 2_048;
const localPath = /^\/(?!\/)[A-Za-z0-9._~!$&'()*+,;=:@%/-]*(?![\s\S])/u;

const parameters = {
  type: "object",
  additionalProperties: false,
  required: ["mode", "port"],
  properties: {
    mode: { type: "string", enum: ["tcp", "http"], description: "TCP connect or HTTP HEAD status check on 127.0.0.1." },
    port: { type: "integer", minimum: 1, maximum: 65_535, description: "Single loopback port to check." },
    path: { type: "string", minLength: 1, maxLength: maxPathLength, description: "HTTP only. Absolute path without a host, query, or fragment (default /)." },
    status: { type: "integer", minimum: 200, maximum: 599, description: "HTTP only. Exact status to wait for (default 200). Redirects are not followed." },
    timeoutMs: { type: "integer", minimum: 1, maximum: maxTimeout, description: "Total deadline in milliseconds (default 10000)." },
  },
};

function inRange(value, min, max) {
  return Number.isInteger(value) && value >= min && value <= max;
}

function readArguments(input) {
  if (!input || typeof input !== "object" || Object.keys(input).some((key) => !Object.hasOwn(parameters.properties, key))) {
    throw new Error("Provide only mode, port, timeoutMs, and HTTP-only path and status.");
  }
  const { mode, port, timeoutMs = defaultTimeout, path = "/", status = 200 } = input;
  if (mode !== "tcp" && mode !== "http") throw new Error('mode must be "tcp" or "http".');
  if (!inRange(port, 1, 65_535)) throw new Error("port must be an integer from 1 to 65535.");
  if (!inRange(timeoutMs, 1, maxTimeout)) throw new Error("timeoutMs must be an integer from 1 to 60000.");
  if (mode === "tcp" && (Object.hasOwn(input, "path") || Object.hasOwn(input, "status"))) {
    throw new Error("path and status apply only to HTTP mode.");
  }
  if (typeof path !== "string" || path.length > maxPathLength || !localPath.test(path)) {
    throw new Error("path must start with one slash and contain no host, query, fragment, or whitespace.");
  }
  if (!inRange(status, 200, 599)) throw new Error("status must be an integer from 200 to 599.");
  return { mode, port, timeoutMs, path, status };
}

function probe({ mode, port, path }, signal) {
  return new Promise((resolve) => {
    const failed = (code) => resolve(signal.aborted
      ? { state: "probe_timeout" }
      : { state: "connection_error", code });

    if (mode === "tcp") {
      const socket = createConnection({ host, port, family: 4, signal });
      socket.once("error", (error) => failed(error.code));
      socket.once("connect", () => {
        socket.destroy();
        resolve({ state: "connected" });
      });
      return;
    }

    const probeRequest = request({
      hostname: host, port, family: 4, method: "HEAD", path, agent: false, signal,
    }, (response) => {
      resolve({ state: "http_status", status: response.statusCode });
      response.destroy();
    });
    probeRequest.once("error", (error) => failed(error.code));
    probeRequest.once("close", () => failed("ECONNRESET"));
    probeRequest.end();
  });
}

async function waitFor(target, signal) {
  const started = performance.now();
  const elapsed = () => performance.now() - started;
  const deadline = AbortSignal.timeout(target.timeoutMs);
  const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
  let attempts = 0;
  let lastProbe = null;
  let state = "timeout";

  while (!stop.aborted && elapsed() < target.timeoutMs) {
    attempts += 1;
    const result = await probe(target, AbortSignal.any([stop, AbortSignal.timeout(probeTimeout)]));
    if (signal?.aborted) break;
    lastProbe = result;
    if (deadline.aborted || elapsed() >= target.timeoutMs) break;
    if (result.state === "connected" || (result.state === "http_status" && result.status === target.status)) {
      state = "ready";
      break;
    }
    await sleep(interval, undefined, { signal: stop }).catch((error) => {
      if (error.name !== "AbortError") throw error;
    });
  }

  return { state: signal?.aborted ? "cancelled" : state, elapsedMs: Math.round(elapsed()), attempts, lastProbe };
}

export function registerWaitFor(pi) {
  pi.registerTool({
    name: "wait_for",
    exposure: exposure("wait_for"),
    label: "Wait for local service",
    description: "Wait until a service on 127.0.0.1 accepts a TCP connection or returns an exact HTTP HEAD status. Use after starting a local dev server instead of sleeping or polling in a shell. Checks one port and one optional path; does not launch a process, follow redirects, or read bodies. Reports ready, timeout, or cancellation with elapsed time and the last probe.",
    promptSnippet: "Wait for one localhost TCP port or HTTP HEAD status",
    parameters,
    async execute(_id, input, signal) {
      const details = await waitFor(readArguments(input), signal);
      return { content: [{ type: "text", text: JSON.stringify(details) }], details };
    },
  });
}
