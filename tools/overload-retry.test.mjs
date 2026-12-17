import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { PiWorker } from "../src-tauri/src/pi-rpc-worker.js";

const install = process.env.ARMETIQ_PI_INSTALL;
const fixture = `import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/compat";
export default function (pi) {
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  pi.registerProvider("retry-fixture", {
    baseUrl: "http://127.0.0.1:1", apiKey: "offline-fixture-only", api: "retry-fixture",
    models: [{ id: "model", name: "Fixture", reasoning: false, input: ["text"], cost, contextWindow: 32000, maxTokens: 1000 }],
    streamSimple(model) {
      const stream = createAssistantMessageEventStream();
      const error = { role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id,
        usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } },
        stopReason: "error", errorMessage: "529 overloaded_error", timestamp: Date.now() };
      queueMicrotask(() => { stream.push({ type: "error", reason: "error", error }); stream.end(); });
      return stream;
    },
  });
}`;

test("Pi retries an overloaded provider after 5, 10 and 15 seconds, then stops", {
  skip: !install && "ARMETIQ_PI_INSTALL is not set", timeout: 50_000,
}, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "armetiq-overload-"));
  const provider = join(root, "provider.js");
  const extension = fileURLToPath(new URL("../src-tauri/src/overload-retry.js", import.meta.url));
  await writeFile(provider, fixture);
  const records = [];
  const worker = new PiWorker({
    executable: join(install, process.platform === "win32" ? "pi.exe" : "pi"),
    cwd: root,
    env: Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      /^(systemroot|windir|comspec|path|pathext|temp|tmp|tmpdir|home|userprofile|localappdata)$/i.test(key))),
    args: ["--no-session", "--no-extensions", "--no-mcp", "--no-skills", "--no-context-files", "--no-prompt-templates",
      "--agent-dir", join(root, "agent"), "-e", provider, "-e", extension, "--model", "retry-fixture/model"],
    onRecord: (record) => records.push(record),
  });
  t.after(async () => {
    worker.close();
    await rm(root, { force: true, recursive: true, maxRetries: 15, retryDelay: 100 });
  });
  await assert.rejects(worker.prompt("Reply"), /finished without a usable answer/);
  assert.deepEqual(records.filter(({ type }) => type === "auto_retry_start").map(({ delayMs }) => delayMs), [5000, 10000, 15000]);
  assert.equal(records.filter(({ type }) => type === "agent_start").length, 4);
});
