import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import installUsage, { captureQuotaAccount, quotaEvidence } from "./provider-usage.js";

const codex = { provider: "openai-codex", baseUrl: "https://chatgpt.com" };
const kimi = { provider: "kimi-coding", baseUrl: "https://api.kimi.com" };
const usageNotice = "armetiq-usage:";
const requestId = "armetiq-settings-00000000-0000-0000-0000-000000000000";
const token = (account) => `header.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: account }, sub: "user" })).toString("base64url")}.sig`;
const result = (used_percent) => Response.json({
  rate_limit: { primary_window: { used_percent, limit_window_seconds: 18_000 } },
  credits: { has_credits: true, balance: "150" },
});

test("only hosted Codex confirms an explicit usage limit without a reset time", () => {
  const model = { provider: "openai-codex", id: "fixture", baseUrl: "https://chatgpt.com/backend-api" };
  const failure = { provider: model.provider, model: model.id, errorMessage: "Codex error: The usage limit has been reached" };
  assert.equal(quotaEvidence(model, failure)?.confirmed, true);
  assert.equal(quotaEvidence({ ...model, baseUrl: "https://example.com" }, failure), undefined);
  assert.equal(quotaEvidence(model, { ...failure, errorMessage: "Codex error: Too many requests" }), undefined);
});

test("a delayed Codex quota probe cannot read a different account", async (t) => {
  const model = { provider: "openai-codex", id: "fixture", baseUrl: "https://chatgpt.com/backend-api" };
  let account = "account-one";
  const registry = { getApiKeyAndHeaders: () => ({ ok: true, apiKey: token(account) }) };
  const expected = await captureQuotaAccount(registry, model);
  assert.ok(expected);
  const failure = { provider: model.provider, model: model.id, errorMessage: "You have hit your ChatGPT usage limit." };
  const { probeAccount } = quotaEvidence(model, failure);
  const fetchUsage = t.mock.method(globalThis, "fetch", () => result(100));
  const signal = AbortSignal.timeout(1_000);
  account = "account-two";
  assert.deepEqual(await probeAccount(registry, model, signal, expected), []);
  assert.equal(fetchUsage.mock.callCount(), 0);
  account = "account-one";
  assert.equal((await probeAccount(registry, model, signal, expected))[0].usedPercent, 100);
  assert.equal(fetchUsage.mock.callCount(), 1);
});

test("refreshes only the requested provider and drops readings for a replaced account", { timeout: 3_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "armetiq-usage-test-"));
  const previousFile = process.env.ARMETIQ_USAGE_FILE;
  process.env.ARMETIQ_USAGE_FILE = join(dir, "usage.json");
  t.after(() => {
    if (previousFile === undefined) delete process.env.ARMETIQ_USAGE_FILE;
    else process.env.ARMETIQ_USAGE_FILE = previousFile;
    rmSync(dir, { recursive: true, force: true });
  });

  const hooks = new Map();
  const auth = new Map();
  const commands = new Map();
  const notices = [];
  const bus = new EventEmitter();
  const pi = {
    on: (name, handler) => hooks.set(name, handler),
    events: { on: (name, handler) => auth.set(name, handler) },
    registerCommand: (name, { handler }) => commands.set(name, handler),
  };
  let account = "account-one";
  let used = 42;
  let pending;
  const calls = [];
  const ctx = {
    ui: { notify(message) {
      if (!message.startsWith(usageNotice)) return;
      const update = JSON.parse(message.slice(usageNotice.length));
      notices.push(update);
      bus.emit(update.provider, update);
    } },
    modelRegistry: {
      getAvailable: () => [codex, kimi],
      getApiKeyAndHeaders: (model) => {
        return { ok: true, apiKey: model === codex ? token(account) : "fixture-key" };
      },
    },
  };
  t.mock.method(globalThis, "fetch", (url) => {
    calls.push(url);
    if (url.startsWith(codex.baseUrl)) {
      bus.emit("codex-fetch");
      return pending?.promise ?? result(used);
    }
    assert.ok(url.startsWith(kimi.baseUrl));
    return Response.json({ usage: { limit: 50, used: 10 } });
  });

  const finished = (provider) => new Promise((resolve) => {
    const handle = (update) => {
      if (update.refreshing || !update.reading) return;
      bus.off(provider, handle);
      resolve(update.reading);
    };
    bus.on(provider, handle);
  });
  installUsage(pi);
  const initial = Promise.all([finished(codex.provider), finished(kimi.provider)]);
  hooks.get("session_start")({}, ctx);
  const [first] = await initial;
  assert.equal(first.balance, "150 credits");
  assert.equal(first.windows[0].periodSeconds, 18_000);
  assert.equal(first.windows[0].scope, null);

  calls.length = 0;
  pending = Promise.withResolvers();
  const fetching = once(bus, "codex-fetch");
  await commands.get("armetiq-usage")(`${requestId} ${codex.provider}`, ctx);
  await fetching;
  assert.deepEqual(calls, [`${codex.baseUrl}/backend-api/wham/usage`]);
  assert.equal(notices.at(-1).refreshing, true);

  auth.get("armetiq:usage-auth-changed")({ provider: codex.provider });
  assert.equal(notices.at(-1).reading, null);
  assert.equal(notices.at(-1).invalidated, true);
  pending.resolve(result(99));
  pending = undefined;
  await setImmediate();
  assert.equal(notices.at(-1).reading, null, "an in-flight reading cannot restore the disconnected account");

  account = "account-two";
  used = 20;
  const refreshed = finished(codex.provider);
  await commands.get("armetiq-usage")(`${requestId} ${codex.provider}`, ctx);
  assert.equal((await refreshed).windows[0].usedPercent, 20);

  hooks.get("session_shutdown")();
  account = "account-three";
  used = 7;
  notices.length = 0;
  installUsage(pi);
  const changed = finished(codex.provider);
  hooks.get("session_start")({}, ctx);
  assert.equal((await changed).windows[0].usedPercent, 7);
  assert.ok(notices.filter(({ provider }) => provider === codex.provider)
    .every(({ reading }) => !reading || reading.windows[0].usedPercent === 7), "fresh disk data from a different account must never be shown");
  hooks.get("session_shutdown")();
});
