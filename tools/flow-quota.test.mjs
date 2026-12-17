import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { PiWorker } from "../src-tauri/src/pi-rpc-worker.js";

const fixture = `import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/compat";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { Type } from "typebox";
const cost = {input:0,output:0,cacheRead:0,cacheWrite:0};
const usage = {...cost,totalTokens:0,cost:{...cost,total:0}};
export default function(pi) {
  const mode = process.env.FIXTURE_QUOTA_MODE;
  let ui;
  pi.on("before_agent_start", (_event, ctx) => { ui = ctx.ui; });
  globalThis.fetch = async (url, { method, signal } = {}) => {
    if (String(url).startsWith("https://pi.dev/api/models/providers/")) return new Response(null, {status:503});
    appendFileSync("usage-requests.txt", method + " " + url + "\\n");
    if (method !== "GET" || url !== "https://chatgpt.com/backend-api/wham/usage") throw new Error("Unexpected offline usage request");
    if (mode === "codex-query-cancel") {
      ui.notify("Offline Codex usage check pending");
      return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), {once:true}));
    }
    const resets = Math.ceil((Date.now() + 400) / 1000);
    const windows = (used_percent, limit_window_seconds = 18_000) => ({ primary_window: { used_percent, reset_at: resets, limit_window_seconds } });
    return Response.json({rate_limit:windows(mode === "codex-stale" ? 100 : 48, 604_800), additional_rate_limits:[{
      limit_name:["codex-fresh", "codex-stale"].includes(mode) ? "primary" : "different-model", rate_limit:windows(mode === "codex-stale" ? 48 : 100),
    }], rate_limit_reset_credits:{available_count:3}});
  };
  pi.registerTool({name:"fixture_side_effect",label:"Write fixture",description:"Write one fixture line",parameters:Type.Object({}),
    async execute() {
      appendFileSync("effects.txt", "wrote\\n");
      return {content:[{type:"text",text:"Wrote fixture."}]};
    }});
  for (const [provider, ids] of [["quota-test",["root","alternate"]],["claude-code",["primary","backup"]],["openai-codex",["primary"]]]) {
    pi.registerProvider(provider, {baseUrl:provider === "openai-codex" ? "https://chatgpt.com/backend-api" : "http://127.0.0.1:1",
      apiKey:provider === "openai-codex" ? "offline." + Buffer.from(JSON.stringify({"https://api.openai.com/auth":{chatgpt_account_id:"offline-fixture"}})).toString("base64url") + ".fixture" : "offline-fixture-only",
      api:"quota-fixture-" + provider,streamSimple,
      models:ids.map(id => ({id,name:provider + "/" + id,reasoning:false,input:["text"],cost,contextWindow:32000,maxTokens:1000}))});
  }
  function streamSimple(model, context) {
    const content = [];
    const message = {role:"assistant",content,api:model.api,provider:model.provider,model:model.id,usage,stopReason:"stop",timestamp:Date.now()};
    const text = (value) => content.push({type:"text",text:value});
    if (model.id === "root") {
      if (context.messages.some(message => message.role === "toolResult")) text("Review the worker report.");
      else {
        content.push({type:"toolCall",id:"work",name:"subagent",arguments:{case:"Work",task:"Do the assignment"}});
        message.stopReason = "toolUse";
      }
    } else if (model.id === "alternate") {
      appendFileSync("attempts.txt", model.provider + "/" + model.id + "\\n");
      text("Fallback result.");
    } else if (mode === "effect" && !context.messages.some(message => message.role === "toolResult")) {
      content.push({type:"toolCall",id:"effect",name:"fixture_side_effect",arguments:{}});
      message.stopReason = "toolUse";
    } else {
      appendFileSync("attempts.txt", model.provider + "/" + model.id + "\\n");
      const waiting = ["wait", "cancel", "codex", "codex-fresh", "codex-stale"].includes(mode);
      if (waiting && existsSync("block.txt")) {
        text("Result after reset.");
      } else {
        message.stopReason = "error";
        if (model.provider === "openai-codex") {
          message.errorMessage = "You have hit your ChatGPT usage limit. Try again in ~0 min.";
          const now = Date.now();
          const scope = ["codex", "codex-fresh", "codex-stale"].includes(mode) ? "primary" : "different-model";
          const usedPercent = mode === "codex-fresh" ? 90 : 100;
          writeFileSync(process.env.ARMETIQ_USAGE_FILE, JSON.stringify({"openai-codex":{provider:"openai-codex",updatedAt:now - (mode === "codex-stale" ? 120_000 : 0),
             windows:[{label:scope + " · 5-hour limit",usedPercent,resetsAt:now + 400}]}}));
        } else if (mode === "ordinary") {
          message.errorMessage = "Unauthorized";
        } else {
          message.errorMessage = "Claude quota exceeded. You've hit your 5-hour limit";
          if (waiting) message.armetiqQuota = {resetsAt:Date.now() + (mode === "cancel" ? 60_000 : 400)};
        }
        if (waiting) writeFileSync("block.txt", "quota reported");
      }
    }
    const stream = createAssistantMessageEventStream();
    queueMicrotask(() => {
      stream.push(message.stopReason === "error" ? {type:"error",reason:"error",error:message} : {type:"done",reason:message.stopReason,message});
      stream.end();
    });
    return stream;
  }
}`;

const install = process.env.ARMETIQ_PI_INSTALL;
const target = (provider, id) => ({ provider, id, effort: "off", speed: "default" });
const alternate = { kind: "fallback", target: target("quota-test", "alternate") };
const wait = { kind: "wait" };
const noticePrefix = "armetiq-subagent:";

async function runCase(t, mode, onQuota) {
  const root = await mkdtemp(join(tmpdir(), "armetiq-flow-quota-"));
  t.after(() => rm(root, { force: true, recursive: true, maxRetries: 15, retryDelay: 100 }));
  const extension = join(root, "provider.js");
  const argsFile = join(root, "args.json");
  const subagent = fileURLToPath(new URL("../src-tauri/src/subagent.js", import.meta.url));
  const args = ["--no-extensions", "--no-mcp", "--no-skills", "--no-context-files", "--no-prompt-templates", "--agent-dir", join(root, "agent"), "-e", extension, "-e", subagent];
  const provider = mode.startsWith("codex") ? "openai-codex" : "claude-code";
  const profile = { id: "fixture", name: "Fixture", orchestrator: target("quota-test", "root"),
    cases: [{ ...target(provider, "primary"), name: "Work", description: "Do the assignment", onQuota }], flow: { routes: [{ agent: "Work", validators: [] }] } };
  await Promise.all([writeFile(extension, fixture), writeFile(argsFile, JSON.stringify(args)), writeFile(join(root, "agent-profile.json"), JSON.stringify(profile)), writeFile(join(root, "usage-requests.txt"), "")]);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(systemroot|windir|comspec|path|pathext|temp|tmp|tmpdir|home|userprofile|localappdata)$/i.test(key)));
  Object.assign(env, { FIXTURE_QUOTA_MODE: mode, ARMETIQ_PI_INSTALL: install, ARMETIQ_SUBAGENT_ARGS: argsFile,
    ARMETIQ_SPEED_FILE: join(root, "speed.json"), ARMETIQ_USAGE_FILE: join(root, "usage.json") });
  const notices = [];
  let report;
  const waiting = Promise.withResolvers();
  const engine = new PiWorker({ executable: join(install, process.platform === "win32" ? "pi.exe" : "pi"),
    args: [...args, "--model", "quota-test/root", "--no-session"], cwd: root, env, onRecord(event) {
      if (typeof event.message === "string" && event.message.startsWith(noticePrefix)) {
        const notice = JSON.parse(event.message.slice(noticePrefix.length));
        notices.push(notice);
        if (notice.flow?.waitUntil) waiting.resolve();
      }
      if (event.message === "Offline Codex usage check pending") waiting.resolve();
      const entry = event.type === "message_end" && event.message?.role === "custom" ? event.message : event.entry;
      if (entry?.details?.subagent?.flow) report = entry.details;
    } });
  const timer = setTimeout(() => engine.close("Offline quota fixture timed out."), 15_000);
  try {
    const pending = engine.prompt("Run the quota fixture.");
    if (mode === "cancel" || mode === "codex-query-cancel") {
      await Promise.race([waiting.promise, pending.then(() => assert.fail("Run settled before waiting."))]);
      const cancelled = assert.rejects(pending, /aborted/);
      await engine.request({ type: "abort" });
      await cancelled;
    } else {
      await pending;
    }
    if (!report) await engine.prompt("Show the status of the prior work.");
    assert.ok(report, `No ${mode} worker report (${notices.map(({ status }) => status).join(", ")}).`);
    const attempts = (await readFile(join(root, "attempts.txt"), "utf8")).trim().split("\n");
    const usageRequests = (await readFile(join(root, "usage-requests.txt"), "utf8")).trim();
    return { attempts, notices, report, root, usageRequests };
  } finally {
    clearTimeout(timer);
    engine.close();
  }
}

const offline = { skip: !install && "ARMETIQ_PI_INSTALL is not set" };

test("flow quota policies switch providers once or stop after the fallback is also exhausted", offline, async (t) => {
  const recovered = await runCase(t, "fallback", alternate);
  assert.deepEqual(recovered.attempts, ["claude-code/primary", "quota-test/alternate"]);
  assert.equal(recovered.report.subagent.model, "quota-test/alternate");
  assert.equal(recovered.report.subagent.flow.provider, "quota-test");
  assert.equal(recovered.report.subagent.flow.fallbackFrom, "claude-code/primary");
  assert.ok(recovered.notices.some(({ flow, status }) => flow?.fallbackFrom && status === "working"));
  const exhausted = await runCase(t, "fallback", { kind: "fallback", target: target("claude-code", "backup") });
  assert.deepEqual(exhausted.attempts, ["claude-code/primary", "claude-code/backup"]);
  assert.match(exhausted.report.report.text, /already been attempted/);
});

test("flow waits for exact Claude resets or a corroborated model-specific or account-wide Codex reset", offline, async (t) => {
  for (const mode of ["wait", "codex", "codex-fresh", "codex-stale"]) {
    const { attempts, notices, report, usageRequests } = await runCase(t, mode, wait);
    assert.equal(usageRequests, ["codex-fresh", "codex-stale"].includes(mode) ? "GET https://chatgpt.com/backend-api/wham/usage" : "");
    assert.equal(attempts.length, 2);
    assert.ok(notices.some(({ status, flow }) => status === "waiting" && Number.isSafeInteger(flow?.waitUntil)));
    assert.match(report.report.text, /Result after reset/);
    assert.equal(report.subagent.flow.waitUntil, undefined);
  }
});

test("stopping an active quota wait does not restart the worker", offline, async (t) => {
  const { attempts, report } = await runCase(t, "cancel", wait);
  assert.deepEqual(attempts, ["claude-code/primary"]);
  assert.equal(report.report.status, "stopped");
  assert.equal(report.subagent.flow.handoff, "interrupted");
  assert.equal(report.subagent.flow.waitUntil, undefined);
  const checking = await runCase(t, "codex-query-cancel", wait);
  assert.deepEqual(checking.attempts, ["openai-codex/primary"]);
  assert.equal(checking.report.report.status, "stopped");
  assert.equal(checking.usageRequests, "GET https://chatgpt.com/backend-api/wham/usage");
});

test("flow does not retry quota without a policy, unknown resets, ordinary errors, or a wrong model's quota", offline, async (t) => {
  for (const [mode, policy, reason] of [
    ["fallback", undefined, /Claude quota exceeded/],
    ["fallback", wait, /trustworthy future reset/],
    ["ordinary", alternate, null],
    ["codex-other", alternate, /Could not confirm an exhausted account quota for this model/],
  ]) {
    const { attempts, report } = await runCase(t, mode, policy);
    assert.equal(attempts.length, 1);
    assert.equal(report.report.status, "failed");
    if (reason) assert.match(report.report.text, reason);
    else assert.doesNotMatch(report.report.text, /quota|reset|fallback/i);
  }
});

test("a quota failure after a tool executes never replays the assignment", offline, async (t) => {
  const { attempts, report, root } = await runCase(t, "effect", alternate);
  assert.deepEqual(attempts, ["claude-code/primary"]);
  assert.equal(await readFile(join(root, "effects.txt"), "utf8"), "wrote\n");
  assert.match(report.report.text, /already produced output or started a tool/);
});
