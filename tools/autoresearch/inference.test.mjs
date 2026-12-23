import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { zstdDecompressSync } from "node:zlib";
import { loginAccess } from "./host-login.mjs";
import { PiWorker } from "../../src-tauri/src/pi-rpc-worker.js";
import { codexRequestCeilingUsd, createCodexInferenceBridge, createInferenceBridge, createInferenceBudget, createTrialBudget, inferenceModel, inferenceTitle } from "./inference.mjs";

const [provider, id] = inferenceModel.split("/");
const model = { provider, id, api: "openai-codex-responses", contextWindow: 500000,
  cost: { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1 } };
const sentinel = "offline-host-token";

test("host login requests only read-only Codex access and rejects unscoped or stale replies", async () => {
  const env = { ARMETIQ_VAULT_EXE: process.execPath, ARMETIQ_CREDENTIAL_DIR: tmpdir(), SystemRoot: tmpdir(), EXTRA: sentinel };
  const valid = { type: "oauth", access: sentinel, expires: Date.now() + 600_000 };
  const read = async (exe, request, scope) => {
    assert.equal(exe, process.execPath);
    assert.deepEqual(request, { op: "read", provider: "openai-codex" });
    assert.deepEqual(scope, { SystemRoot: tmpdir(), ARMETIQ_CREDENTIAL_DIR: tmpdir(), ARMETIQ_VAULT_TERRA_READ_ONLY: "1" });
    return valid;
  };
  assert.equal(await loginAccess(read, env), sentinel);
  for (const reply of [null, { ...valid, refresh: "private" }, { ...valid, type: "api_key" },
    { ...valid, expires: Date.now() + 360_000 }, { ...valid, access: "bad\nvalue" }]) {
    await assert.rejects(loginAccess(async () => reply, env), /No valid access-only/);
  }
});
const emptyRequest = { messages: [{ role: "user", content: "Check the dispatch." }] };
const event = (request = emptyRequest) => ({ type: "extension_ui_request", method: "input", title: inferenceTitle,
  placeholder: JSON.stringify(request) });
const usage = { input: 10, output: 2, cacheRead: 3, cacheWrite: 0, totalTokens: 15, cost: { total: 999 } };
const assistant = (content, stopReason = "stop") => ({ result: async () => ({ role: "assistant", content, usage, stopReason }) });
const text = value => ({ type: "text", text: value });
const bridgeWith = (streamSimple, options = {}) => createInferenceBridge({ model, apiKey: sentinel, maxCostUsd: 2, streamSimple, ...options });
const unwrap = async response => JSON.parse((await response).value);

test("host rejects control fields, oversized prompts and unsafe tool schemas before starting inference", async () => {
  const bridge = bridgeWith(() => assert.fail("Invalid requests must not reach the provider"));
  for (const request of [
    { ...emptyRequest, model: "other", apiKey: "untrusted", endpoint: "https://example.test" },
    { messages: [{ role: "assistant", content: [], stopReason: "stop", usage }] },
    { messages: [{ role: "user", content: [{ type: "image", data: "opaque", mimeType: "image/png" }] }] },
    { messages: [{ role: "user", content: "é".repeat(150_000) }] },
    { messages: [{ role: "system", content: "", toolsAdded: [{ name: "read", description: "read",
      parameters: JSON.parse('{"__proto__":{"polluted":true}}') }] }, ...emptyRequest.messages] },
  ]) assert.deepEqual(await unwrap(bridge.reply(event(request))), { ok: false, code: "invalid_request" });
  assert.equal(bridge.reply({ ...event(), method: "select" }), undefined);
  assert.equal(bridge.stats().requests, 0);
});

test("only the host can select a shared cache route for continuation requests", async () => {
  const routes = [];
  const bridge = bridgeWith((_, __, options) => {
    routes.push(options.sessionId);
    return assistant([text("ok")]);
  });
  const request = { ...event(), sessionId: "untrusted" };
  for (const route of [undefined, "chat", "chat"]) assert.ok((await unwrap(bridge.reply(request, route))).ok);
  assert.deepEqual(routes, [undefined, "chat", "chat"]);
});

test("host supplies only fixed controls, returns inert tool requests, and reconciles usage from host rates", async () => {
  const toolCall = { type: "toolCall", name: "read", id: "call_1|fc_1", arguments: { path: "receipt.txt" } };
  const bridge = bridgeWith((selected, context, options) => {
    assert.equal(selected, model);
    assert.equal(context.messages[0].toolsAdded[0].name, "read");
    assert.equal(options.apiKey, sentinel);
    assert.equal(options.transport, "sse");
    assert.equal(options.maxRetries, 0);
    return assistant([{ ...toolCall, thoughtSignature: sentinel }], "toolUse");
  }, { maxRequests: 1 });
  const request = { messages: [{ role: "system", content: "", toolsAdded: [{ name: "read", description: "Read sandbox file", parameters: { type: "object" } }] }, ...emptyRequest.messages] };
  const response = await unwrap(bridge.reply(event(request)));
  assert.deepEqual(response.content, [toolCall]);
  assert.equal(response.usage.cost.total, (10 + 2 * 5 + 3 * 0.1) / 1e6);
  assert.equal(bridge.stats().costUsd, response.usage.cost.total);
  assert.equal(bridge.stats().completed, 1);
  assert.deepEqual(await unwrap(bridge.reply(event())), { ok: false, code: "unavailable" });
});

test("host reserves budget across concurrent requests and never exposes provider errors", async () => {
  let finish;
  const bridge = bridgeWith(() => ({ result: () => new Promise(resolve => { finish = resolve; }) }), { maxCostUsd: 1 });
  const pending = bridge.reply(event());
  assert.deepEqual(await unwrap(bridge.reply(event())), { ok: false, code: "unavailable" });
  finish({ role: "assistant", stopReason: "error", errorMessage: sentinel });
  assert.deepEqual(await unwrap(pending), { ok: false, code: "inference_failed" });
  assert.deepEqual(await unwrap(bridge.reply(event())), { ok: false, code: "unavailable" });
  assert.equal(bridge.stats().reservedUsd, 0);
  assert.ok(bridge.stats().uncertainUsd > 0);
});

test("a trial holds one shared in-flight allowance while each job stops on its own settled cost", async () => {
  const budget = createInferenceBudget({ maxCostUsd: 0.6 });
  let finish;
  const wait = () => ({ result: () => new Promise(resolve => { finish = resolve; }) });
  const first = bridgeWith(wait, { budget, maxCostUsd: 0.00002 });
  const second = bridgeWith(() => assistant([text("Second job")]), { budget, maxCostUsd: 0.00002 });
  const pending = first.reply(event());
  assert.ok(budget.stats().reservedUsd > 0.5);
  assert.deepEqual(await unwrap(second.reply(event())), { ok: false, code: "unavailable" });
  finish(await assistant([text("First job")]).result());
  assert.equal((await unwrap(pending)).ok, true);
  assert.equal(budget.stats().reservedUsd, 0);
  assert.deepEqual(await unwrap(first.reply(event())), { ok: false, code: "unavailable" });
  assert.equal((await unwrap(second.reply(event()))).ok, true);
  assert.equal(budget.stats().costUsd, first.stats().costUsd + second.stats().costUsd);
});

test("one serial trial queues its fourth concurrent request until a receipt frees capacity", async () => {
  const budget = createTrialBudget(inferenceModel, 10);
  const releases = Array.from({ length: 3 }, () => budget.reserve(codexRequestCeilingUsd));
  assert.equal(budget.stats().reservedUsd, 7.89);
  const waiting = budget.waitForRelease();
  assert.ok(waiting);
  assert.equal(budget.reserve(codexRequestCeilingUsd), undefined);
  releases[0](0.01);
  await waiting;
  const fourth = budget.reserve(codexRequestCeilingUsd);
  fourth(0.01);
  releases[1]();
  releases[2]();
  assert.deepEqual(budget.stats(), { costUsd: 0.02, reservedUsd: 0, uncertainUsd: 5.26 });
});

test("parallel admission waits for receipts and never spends a missing receipt twice", async () => {
  for (const missing of [false, true]) {
    const budget = createInferenceBudget({ maxCostUsd: 0.6, queue: true });
    const first = Promise.withResolvers();
    const active = bridgeWith(() => ({ result: () => first.promise }), { budget });
    let sent = 0;
    const queued = bridgeWith(() => { sent++; return assistant([text("Queued")]); }, { budget });
    const a = active.reply(event());
    const b = queued.reply(event());
    assert.equal(sent, 0);
    first.resolve(missing ? null : await assistant([text("First")]).result());
    await a;
    assert.equal((await unwrap(b)).ok, !missing);
    assert.equal(sent, Number(!missing));
    assert.equal(budget.stats().reservedUsd, 0);
  }
});

test("host times out a stalled stream, including when it ignores cancellation", async () => {
  let signal;
  const bridge = bridgeWith((_model, _context, options) => {
    signal = options.signal;
    return { result: () => new Promise(() => {}) };
  }, { timeoutMs: 20 });
  assert.deepEqual(await unwrap(bridge.reply(event())), { ok: false, code: "cancelled" });
  assert.equal(signal.aborted, true);
});

test("installed Codex adapter uses the pinned HTTP route, injected auth and provider usage offline", {
  skip: !process.env.ARMETIQ_PI_NODE,
}, async t => {
  const claim = Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "offline-fixture" } })).toString("base64");
  const fakeToken = `offline.${claim}.offline`;
  const fetch = t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "https://chatgpt.com/backend-api/codex/responses");
    assert.equal(init.redirect, "error");
    assert.equal(init.headers.get("authorization"), `Bearer ${fakeToken}`);
    const body = JSON.parse(typeof init.body === "string" ? init.body : zstdDecompressSync(init.body).toString());
    assert.equal(body.model, id);
    assert.equal(body.max_output_tokens, 8192);
    assert.equal(body.store, false);
    assert.ok(!JSON.stringify(body).includes(fakeToken));
    const item = { type: "message", id: "msg_1", role: "assistant", content: [{ type: "output_text", text: "Offline Codex response." }] };
    const events = [
      { type: "response.output_item.done", output_index: 0, item },
      { type: "response.completed", response: { status: "completed", output: [item], usage: { input_tokens: 13,
        input_tokens_details: { cached_tokens: 3 }, output_tokens: 2, total_tokens: 15 } } },
    ];
    return new Response(events.map(value => `data: ${JSON.stringify(value)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  });
  const budget = createInferenceBudget({ maxCostUsd: codexRequestCeilingUsd });
  const options = { sdkRoot: process.env.ARMETIQ_PI_NODE, budget };
  const missingAuth = await createCodexInferenceBridge({ ...options, apiKey: "invalid-fixture-token" });
  assert.deepEqual(await unwrap(missingAuth.reply(event())), { ok: false, code: "inference_failed" });
  assert.deepEqual(budget.stats(), { costUsd: 0, reservedUsd: 0, uncertainUsd: 0 });
  const bridge = await createCodexInferenceBridge({ ...options, apiKey: fakeToken });
  const response = await unwrap(bridge.reply(event()));
  assert.deepEqual(response.content, [text("Offline Codex response.")]);
  assert.equal(response.usage.totalTokens, 15);
  assert.equal(bridge.stats().completed, 1);
  assert.equal(fetch.mock.callCount(), 1);
});

test("real Pi routes a model round trip through its extension UI, without provider networking", {
  skip: !process.env.ARMETIQ_PI_INSTALL, timeout: 20_000,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), "armetiq-inference-"));
  const bridge = bridgeWith((_model, context) => {
    assert.ok(context.messages.some(message => message.role === "user" && JSON.stringify(message.content).includes("Dispatch check")));
    return assistant([text("Bridge reply delivered.")]);
  });
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(systemroot|windir|comspec|path|pathext|temp|tmp)$/i.test(key)));
  Object.assign(env, { HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root,
    PI_CODING_AGENT_DIR: join(root, "agent"), PI_CODING_AGENT_SESSION_DIR: join(root, "sessions") });
  const worker = new PiWorker({ executable: join(process.env.ARMETIQ_PI_INSTALL, process.platform === "win32" ? "pi.exe" : "pi"),
    cwd: root, env, args: ["--no-session", "--no-extensions", "--no-skills", "--no-mcp", "--no-context-files", "--no-prompt-templates",
      "--no-builtin-tools", "-e", fileURLToPath(new URL("./fixtures/inference.js", import.meta.url))], onRecord(record) {
      const answer = bridge.reply(record);
      if (answer !== undefined) void Promise.resolve(answer).then(reply => {
        worker.send({ type: "extension_ui_response", id: record.id, ...reply });
      }).catch(() => worker.close("Offline bridge transport failed."));
    } });
  t.after(async () => {
    bridge.close();
    worker.close();
    await worker.closed;
    await rm(root, { force: true, recursive: true, maxRetries: 10 });
  });
  const selected = await worker.request({ type: "set_model", provider, modelId: id });
  assert.equal(selected.id, id);
  assert.equal(selected.api, "armetiq-eval-inference");
  await worker.request({ type: "set_auto_retry", enabled: false });
  assert.equal(await worker.prompt("Dispatch check"), "Bridge reply delivered.");
  assert.equal(bridge.stats().completed, 1);
});
