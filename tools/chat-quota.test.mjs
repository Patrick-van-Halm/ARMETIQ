import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { PiWorker } from "../src-tauri/src/pi-rpc-worker.js";

const hooks = registerHooks({
  resolve(specifier, context, next) {
    return next(specifier.startsWith(".") && !extname(specifier) && context.parentURL?.includes("/src/") ? `${specifier}.ts` : specifier, context);
  },
});
const { applyEvent } = await import("../src/engine/pi-session-events.ts");
const { emptySession } = await import("../src/engine/pi-workspace-state.ts");
const { chatQuotaNotice, invalidateChatQuota, recoverableChatQuota, retryableNetworkReply } = await import("../src/engine/chat-quota.ts");
const { shouldSuggestDone } = await import("../src/todos/todo-sessions.ts");
hooks.deregister();

const target = { provider: "quota-fixture", id: "fixture-quota" };
const initialView = () => ({
  ...emptySession,
  session: { id: "fixture", processId: "fixture", connected: true, ready: true },
  modelSettings: { active: target, activeAgentId: null },
});
const event = (state, input) => applyEvent(state, input, true);

const install = process.env.ARMETIQ_PI_INSTALL;
test("Pi's provider-neutral quota reaches chat recovery, but work already started cannot resume automatically", {
  skip: !install && "ARMETIQ_PI_INSTALL is not set", timeout: 20_000,
}, async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "armetiq-chat-quota-"));
  const fixture = fileURLToPath(new URL("./chat-quota-fixture.js", import.meta.url));
  const adapter = fileURLToPath(new URL("../src-tauri/src/chat-quota.js", import.meta.url));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(systemroot|windir|comspec|path|pathext|temp|tmp|tmpdir|home|userprofile|localappdata)$/i.test(key)));
  let view = initialView();
  let notice;
  const worker = new PiWorker({
    executable: join(install, process.platform === "win32" ? "pi.exe" : "pi"),
    cwd, env,
    args: ["--no-session", "--no-extensions", "--no-skills", "--no-mcp", "--no-context-files", "--agent-dir", join(cwd, "agent"), "-e", fixture, "-e", adapter],
    onRecord(record) {
      view = event(view, record);
      if (typeof record.message === "string" && record.message.startsWith(chatQuotaNotice)) notice?.();
    },
  });
  t.after(async () => {
    worker.close();
    await rm(cwd, { force: true, recursive: true, maxRetries: 15, retryDelay: 100 });
  });
  await worker.request({ type: "set_model", provider: target.provider, modelId: target.id });
  for (const [prompt, auto, hasReset] of [["quota", true, true], ["partial", false, true], ["unknown", false, false]]) {
    const notified = new Promise((resolve) => { notice = resolve; });
    const settled = worker.settled();
    await worker.request({ type: "prompt", message: prompt });
    await Promise.all([settled, notified]);
    const quota = recoverableChatQuota(view);
    assert.equal(quota?.auto, auto, prompt);
    assert.equal(Boolean(quota?.resetsAt), hasReset, prompt);
    assert.match(quota?.message ?? "", /Fixture quota exceeded/, prompt);
    assert.equal(quota.account?.provider, target.provider);
    assert.equal(quota.speed, "default");
  }
});

test("only the current settled network interruption can be retried manually", () => {
  const started = event(initialView(), { type: "agent_start" });
  const reply = event(started, { type: "message_end", message: {
    role: "assistant", provider: target.provider, model: target.id, timestamp: Date.now(),
    content: [], stopReason: "error", errorMessage: "ECONNRESET: The socket connection was closed unexpectedly.",
  } });
  assert.equal(retryableNetworkReply(reply), null);
  const failed = event(reply, { type: "agent_settled" });
  assert.ok(retryableNetworkReply(failed));
  assert.equal(recoverableChatQuota(failed), null);
  assert.equal(retryableNetworkReply({ ...failed, error: "Another error" }), null);
  assert.equal(retryableNetworkReply(event(reply, { type: "agent_settled", aborted: true })), null);
});

test("chat rejects stale quota notices and keeps generic errors and ambiguous history manual", () => {
  const timestamp = Date.now();
  const failure = {
    role: "assistant", provider: "openai-codex", model: "fixture", timestamp,
    content: [], stopReason: "error", errorMessage: "HTTP 429",
  };
  const selection = { active: { provider: failure.provider, id: failure.model }, activeAgentId: null };
  const initial = { ...initialView(), modelSettings: selection };
  const failed = event(event(event(initial, { type: "agent_start" }), {
    type: "message_end", message: failure,
  }), { type: "agent_settled" });
  assert.equal(recoverableChatQuota(failed), null, "generic 429 alone is not quota evidence");
  const notify = (view, changes) => event(view, {
    type: "extension_ui_request", method: "notify",
    message: chatQuotaNotice + JSON.stringify({ provider: failure.provider, model: failure.model, timestamp, resetsAt: timestamp + 10_000, auto: true, ...changes }),
  });
  assert.equal(notify(failed, { timestamp: timestamp - 1 }), failed);
  assert.equal(notify(failed, { provider: "another-account" }), failed);
  const verified = notify(failed, {});
  assert.equal(recoverableChatQuota(verified)?.auto, true);
  assert.equal(notify(failed, { speed: "fast" }), failed);
  const changedSpeed = invalidateChatQuota(verified.chatQuota, { ...selection, speed: "fast" });
  assert.equal(recoverableChatQuota({ ...verified, chatQuota: changedSpeed }), null);
  const signedIn = event({ ...verified, providerAuth: { attempt: Symbol() } }, { type: "host_auth_done", success: true });
  assert.equal(signedIn.modelSettings, null);
  const reloaded = { ...signedIn, modelSettings: selection };
  assert.equal(recoverableChatQuota(reloaded), null, "same model after sign-in cannot resurrect a quota");
  assert.equal(notify(reloaded, {}), reloaded, "a late reply cannot confirm the prior account's quota");
  assert.equal(recoverableChatQuota({ ...verified, modelSettings: { ...selection, activeAgentId: "different-agent" } }), null);
  const changed = { ...selection, active: { ...selection.active, id: "different-model" } };
  const dismissed = { ...verified, chatQuota: invalidateChatQuota(verified.chatQuota, changed) };
  assert.equal(recoverableChatQuota({ ...dismissed, modelSettings: changed }), null);
  assert.equal(recoverableChatQuota(dismissed), null, "switching back does not resurrect recovery");
  assert.equal(notify(dismissed, {}), dismissed, "late notice does not revive a dismissed interruption");
  assert.equal(recoverableChatQuota(notify(failed, { resetsAt: timestamp - 1 }))?.auto, false);
  assert.equal(notify(event(verified, { type: "agent_start" }), {}).chatQuota, null);
  const continuation = { ...initial, run: { prompt: "Continue where you left off.", firstItem: 0, continuingQuota: true } };
  const retried = event(event(continuation, { type: "message_end", message: failure }), { type: "agent_settled" });
  assert.equal(recoverableChatQuota(notify(retried, {}))?.auto, false, "automatic continuation cannot chain");
  const aborted = event(event(continuation, { type: "message_end", message: failure }), { type: "agent_settled", aborted: true });
  assert.equal(notify(aborted, {}).chatQuota, null);

  const historicModel = { ...target, provider: "claude-code" };
  const historicView = { ...initialView(), modelSettings: { ...initialView().modelSettings, active: historicModel } };
  const historic = event(historicView, { type: "host_ready", messages: [{
    ...failure, provider: historicModel.provider, model: historicModel.id, stopReason: "stop",
    content: [{ type: "text", text: "You've hit your 5-hour limit · resets 5pm" }],
  }] });
  assert.match(recoverableChatQuota(historic)?.message ?? "", /5h limit/);
  assert.equal(recoverableChatQuota(historic)?.auto, false);
  assert.equal(shouldSuggestDone({ since: timestamp - 1 }, historic), false);
});
