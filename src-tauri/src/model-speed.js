import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { codexAccount } from "./usage-sources.js";

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

function matchesEndpoint(baseUrl, { origin, path }) {
  if (typeof baseUrl !== "string") return false;
  try {
    const url = new URL(baseUrl);
    return url.protocol === "https:" && url.origin === origin && !url.username && !url.password &&
      (path === undefined || (url.pathname.replace(/\/+$/, "") === path && !url.search && !url.hash));
  } catch {
    return false;
  }
}

async function accountUltrafast(token, accountId) {
  // Use Codex's authenticated catalog, not plan names or bundled model metadata.
  // aislop-ignore-next-line ai-slop/hardcoded-url -- Codex model catalog endpoint, same in every environment
  const response = await fetch("https://chatgpt.com/backend-api/codex/models?client_version=0.171.0", {
    headers: { Authorization: `Bearer ${token}`, "ChatGPT-Account-ID": accountId },
    redirect: "error",
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) return null;
  const catalog = await response.json();
  if (!Array.isArray(catalog?.models)) return null;
  return catalog.models.filter((model) => typeof model?.slug === "string" && model.visibility === "list" &&
    Array.isArray(model.service_tiers) && model.service_tiers.some((tier) => tier?.id === "ultrafast"))
    .map((model) => model.slug);
}

// A subagent runs at its saved speed on its own model, or at the session's speed when none is saved.
function subagentPreference(session, model) {
  const settings = readJson(process.env.ARMETIQ_SUBAGENT_FILE ?? "");
  const speed = process.env.ARMETIQ_SUBAGENT_CASE_SPEED ??
    (typeof settings?.speed === "string" ? settings.speed : session?.speed);
  if (typeof speed !== "string" || speed === "default") return undefined;
  return { provider: model.provider, id: model.id, speed };
}

const rules = readJson(new URL("./speed-models.json", import.meta.url));

const ultrafastRule = Array.isArray(rules) && rules.find((rule) => rule?.provider === "openai-codex" && rule.speeds?.includes("ultrafast"));
let cached;
async function ultrafastModels(model, auth) {
  try {
    if (!ultrafastRule || !model || model.provider !== ultrafastRule.provider || model.api !== ultrafastRule.api ||
      !ultrafastRule.models.includes(model.id) || !matchesEndpoint(model.baseUrl, ultrafastRule) ||
      !auth?.ok || !matchesEndpoint(auth.baseUrl ?? model.baseUrl, ultrafastRule)) return [];
    const token = auth.apiKey;
    if (cached && cached.token === token && cached.expires > Date.now()) return cached.models;
    const account = codexAccount(token);
    if (account === undefined) return null;
    if (!account) return [];
    const catalog = await accountUltrafast(token, account.id);
    if (!catalog) return null;
    const models = catalog.filter((id) => ultrafastRule.models.includes(id));
    cached = { token, models, expires: Date.now() + (models.length ? 60_000 : 15_000) };
    return models;
  } catch {
    return null;
  }
}

// An unverified account must not look like a verified empty list in Settings.
async function probeUltrafast(registry, models) {
  try {
    const model = (models ?? registry.getAvailable()).find((item) => ultrafastRule && item.provider === ultrafastRule.provider &&
      item.api === ultrafastRule.api && ultrafastRule.models.includes(item.id) && matchesEndpoint(item.baseUrl, ultrafastRule));
    if (model) return await ultrafastModels(model, await registry.getApiKeyAndHeaders(model));
  } catch {
    return null;
  }
  return [];
}

export async function availableUltrafast(registry, models) {
  return (await probeUltrafast(registry, models)) ?? [];
}

export default function (pi) {
  const preferenceFile = process.env.ARMETIQ_SPEED_FILE;
  if (!preferenceFile || !isAbsolute(preferenceFile) || !Array.isArray(rules)) return;

  pi.registerCommand("armetiq-ultrafast", {
    description: "Check account availability for Ultrafast",
    handler: async (args, ctx) => {
      const id = args?.trim();
      if (!/^armetiq-settings-[0-9a-f-]{36}$/.test(id ?? "")) return;
      const models = await probeUltrafast(ctx.modelRegistry);
      ctx.ui.notify(`armetiq-ultrafast:${id}:${JSON.stringify(models)}`);
    },
  });

  async function applySpeed({ payload }, ctx) {
    const model = ctx?.model;
    if (!model || typeof model.id !== "string") return;
    const { provider, api, id, baseUrl } = model;
    const openai = provider === "openai" && (api === "openai-responses" || api === "openai-completions");
    const codex = provider === "openai-codex" && api === "openai-codex-responses";
    const anthropic = provider === "anthropic" && api === "anthropic-messages";
    const claudeCode = provider === "claude-code" && api === "claude-code-cli";
    if (!openai && !codex && !anthropic && !claudeCode) return;

    const origin = claudeCode ? "claude-code://cli" : codex ? "https://chatgpt.com" : openai ? "https://api.openai.com" : "https://api.anthropic.com";
    const field = claudeCode ? "fastMode" : anthropic ? "speed" : "service_tier";
    const rule = rules.find((rule) => rule?.provider === provider && rule.api === api &&
      rule.origin === origin && rule.field === field && Array.isArray(rule.models) && rule.models.includes(id));
    if (!rule || !(claudeCode ? baseUrl === rule.origin : matchesEndpoint(baseUrl, rule))) return;

    if (!payload || typeof payload !== "object" || Object.getPrototypeOf(payload) !== Object.prototype) return;
    const payloadModel = Object.getOwnPropertyDescriptor(payload, "model");
    if (!payloadModel?.enumerable || payloadModel.value !== id) return;
    if (!Array.isArray(codex || api === "openai-responses" ? payload.input : payload.messages)) return;
    if (anthropic && (!Number.isInteger(payload.max_tokens) || payload.max_tokens <= 0)) return;

    const session = readJson(preferenceFile);
    const preference = process.env.ARMETIQ_SUBAGENT_ROLE === "worker" ? subagentPreference(session, model) : session;
    if (preference?.provider !== provider || preference.id !== id) return;
    const speeds = Array.isArray(rule.speeds) ? rule.speeds : ["fast"];
    // Ultrafast falls back to Fast where the model or account lacks it.
    let speed = preference.speed === "ultrafast" && !speeds.includes("ultrafast") ? "fast" : preference.speed;
    if (!speeds.includes(speed)) return;
    if (claudeCode) return { ...payload, fastMode: true };

    // Pi's auth can override the model URL, and subscription tokens can use the same origin.
    const auth = await ctx.modelRegistry?.getApiKeyAndHeaders?.(model);
    if (!auth?.ok || !matchesEndpoint(auth.baseUrl ?? baseUrl, rule)) return;
    const key = auth.apiKey;
    if (typeof key !== "string" || !key ||
      (codex ? key.startsWith("sk-") : openai ? !key.startsWith("sk-") : key.includes("sk-ant-oat"))) return;

    if (speed === "ultrafast") {
      const eligible = await ultrafastModels(model, auth);
      if (!eligible) return;
      if (!eligible.includes(id)) {
        if (!speeds.includes("fast")) return;
        speed = "fast";
      }
    }

    // Codex calls the Fast service tier "priority" on the wire.
    return { ...payload, [field]: codex && speed === "fast" ? "priority" : speed };
  }

  let reportedSpeed;
  pi.on("before_provider_request", async (event, ctx) => {
    const payload = await applySpeed(event, ctx);
    if (process.env.ARMETIQ_SUBAGENT_ROLE === "worker") {
      const tier = payload?.service_tier ?? payload?.speed;
      const speed = tier === "ultrafast" ? tier
        : tier === "fast" || tier === "priority" || payload?.fastMode === true ? "fast"
        : "default";
      if (speed !== reportedSpeed) {
        reportedSpeed = speed;
        ctx.ui.notify(`armetiq-subagent-speed:${speed}`);
      }
    }
    return payload;
  });
}
