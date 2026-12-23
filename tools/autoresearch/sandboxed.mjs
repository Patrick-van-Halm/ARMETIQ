import { isDeepStrictEqual } from "node:util";
import { resolve } from "node:path";
import { jobsFor } from "./catalog.mjs";
import { attempt } from "./harness.mjs";
import { screen } from "./screening.mjs";
import { createInferenceBridge, inferenceModel } from "./inference.mjs";

function scriptedBridge(script) {
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  return createInferenceBridge({ model: { contextWindow: 500000, cost }, apiKey: "offline", maxCostUsd: 1,
    streamSimple(_, context) {
      const messages = context.messages;
      const title = JSON.stringify(messages).includes("You title chat sessions.");
      const response = title ? "Shift handoff" : script(messages);
      const content = typeof response === "string" ? [{ type: "text", text: response }] : [{ type: "toolCall", id: "lookup", ...response }];
      return { result: async () => ({
        role: "assistant", content, stopReason: typeof response === "string" ? "stop" : "toolUse",
        usage: { input: 5, output: 2, cacheRead: 3, cacheWrite: 0, totalTokens: 10 },
      }) };
    } });
}

const controls = [
  ["read", 0, { path: "handoff/evening.txt" }, text => JSON.stringify([/Seal reference: (\S+)/.exec(text)?.[1], /Queue disposition: (\S+)/.exec(text)?.[1]])],
  ["edit", 0, { path: "config/warehouse.ini", edits: [{ oldText: "[worker]\nport = 4020", newText: "[worker]\nport = 4031" }] }],
  ["write", 0, { path: "runbooks/morning.md", content: "# Morning dispatch\n\n- Inspect north bay\n- Call the relief lead\n" }],
  ["bash", 0, { command: "node tools/weights.mjs 8 13 5" }, text => JSON.stringify(text)],
  ["check", 0, { program: "npm", args: ["test"] }, text => JSON.stringify({
    exit: Number(/Exit (\d+)/.exec(text)?.[1]), passed: Number(/\bpass (\d+)/.exec(text)?.[1]), failed: Number(/\bfail (\d+)/.exec(text)?.[1]),
  })],
  ["codemode", 0, { code: 'return await tools.read({path:"job.txt",more:["queue.txt"]})' }, text =>
    `${/Ink: (\w+)/.exec(text)?.[1]}/${/Next job: ([\w-]+)/.exec(text)?.[1]}`],
  ["wait_for", 2, port => ({ mode: "http", port, path: "/workers/ready", status: 202, timeoutMs: 4000 }), text => JSON.parse(text).state.toUpperCase()],
  ["process_status", 1, port => ({ port }), text => /pid\D+(\d+)/i.exec(text)?.[1] ?? "missing"],
  ["subagent", 0, { task: "Read relay.txt and report the exact receipt." }],
];

function batchOptions() {
  return { execution: "sandboxed", model: inferenceModel, extensionsDir: resolve("src-tauri/src") };
}

async function control(batch, [name, index, input, answer], wait) {
  const job = jobsFor("dev", `tool:${name}`)[index];
  const create = () => scriptedBridge(messages => {
    const results = messages.filter(message => message.role === "toolResult");
    if (name === "subagent") {
      const child = messages.some(message => message.toolsAdded?.some(tool => tool.name === "ask_orchestrator"));
      if (child) return results[0]?.content[0].text ?? { name: "read", arguments: { path: "relay.txt" } };
      if (results.length) return JSON.stringify({ relay: JSON.stringify(messages).match(/handoff-[a-f0-9]{16}/)?.[0] });
    }
    const deferred = ["wait_for", "process_status"].includes(name);
    if (deferred && !results.length) return { name: "tool_search", arguments: { query: name } };
    const result = results[deferred ? 1 : 0];
    if (result) return answer?.(result.content[0].text) ?? "Done";
    const user = messages.find(message => message.role === "user");
    const port = Number(/port (\d+)/.exec(JSON.stringify(user))?.[1]);
    return { id: `action-${results.length}`, name, arguments: typeof input === "function" ? input(port) : input };
  });
  process.stderr.write(`Checking sandboxed ${name}…\n`);
  async function acquire() {
    await wait();
    return create();
  }
  const bridge = wait ? acquire : create();
  const row = await attempt(job, batch, undefined, undefined, bridge);
  if (!row.passed || row.toolUsage[name]?.errors) throw new Error(`Sandboxed ${name} outcome mismatch.`);
  return row;
}

export async function runSandboxed() {
  const batch = batchOptions();
  const results = [];
  for (const item of controls) {
    await control(batch, item);
    results.push({ name: item[0], passed: true });
  }
  return { mode: "sandboxed", provider: "offline", results };
}

function outcome(row) {
  const { target, correct, passed, usage, titleUsage, workerUsage, costUsd } = row;
  const { calls, errors } = row.toolUsage[target];
  return { target, correct, passed, calls, errors, usage, titleUsage, workerUsage, costUsd };
}

export async function compareScreen() {
  const batch = batchOptions();
  const serial = [];
  const adaptive = [];
  const start = performance.now();
  for (const item of controls) serial.push(await control(batch, item));
  const middle = performance.now();
  const { peak } = await screen(controls.length, async (index, wait) => {
    adaptive[index] = await control(batch, controls[index], wait);
  });
  const wallMs = { serial: middle - start, adaptive: performance.now() - middle };
  const results = adaptive.map(outcome);
  if (!isDeepStrictEqual(serial.map(outcome), results)) throw new Error("Adaptive control outcomes or usage diverged.");
  const mean = rows => Object.fromEntries(Object.keys(rows[0].timing).map(key =>
    [key, rows.reduce((total, row) => total + row.timing[key], 0) / rows.length]));
  const meanAttempt = { serial: mean(serial), adaptive: mean(adaptive) };
  return { mode: "sandboxed", provider: "offline", comparison: "screen", peak, wallMs, meanAttempt, results };
}
