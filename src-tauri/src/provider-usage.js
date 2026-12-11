import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { installedAgent } from "./acp-agents.js";
import { launchClaude } from "./claude-agent.js";
import { fetchClaudeUsage } from "./claude-usage.js";
import { finite, otherSources, providerKey, request, text, time, windowLabel } from "./usage-sources.js";

// Plan usage for each connected provider that reports it: limit windows with their resets,
// credit balances, and Codex's banked resets. Any failure keeps the last known reading.

// aislop-ignore-next-line ai-slop/hardcoded-url -- ChatGPT account API used by Codex, same in every environment
const CODEX = "https://chatgpt.com/backend-api/wham";
const REQUEST_ID = /^armetiq-settings-[0-9a-f-]{36}$/;
const TOKEN = /^[\w.:-]{1,256}$/;

async function codexHeaders(registry) {
  // aislop-ignore-next-line ai-slop/hardcoded-url -- Codex models are served from chatgpt.com
  const token = await providerKey(registry, "openai-codex", "https://chatgpt.com");
  if (!token || token.split(".").length !== 3) return null;
  try {
    const claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
    const account = claims?.["https://api.openai.com/auth"]?.chatgpt_account_id;
    if (typeof account !== "string" || !/^[a-z0-9-]{1,128}$/i.test(account)) return null;
    return { Authorization: `Bearer ${token}`, "ChatGPT-Account-ID": account };
  } catch {
    return null;
  }
}

function codexWindows(limit, prefix = "") {
  return [limit?.primary_window, limit?.secondary_window]
    .filter((window) => finite(window?.used_percent) !== null && finite(window.limit_window_seconds))
    .map((window) => ({
      label: prefix + windowLabel(window.limit_window_seconds),
      usedPercent: window.used_percent,
      resetsAt: finite(window.reset_at) && window.reset_at * 1_000,
    }));
}

async function codexResets(headers, signal, available) {
  const list = await request(`${CODEX}/rate-limit-reset-credits`, { headers, signal }).catch(() => null);
  const resets = (Array.isArray(list?.credits) ? list.credits : [])
    .filter((credit) => text(credit?.id) && TOKEN.test(credit.id) && String(credit.status).toLowerCase() === "available")
    .map((credit) => ({
      id: credit.id,
      title: text(credit.title) ?? "Full reset",
      description: text(credit.description),
      expiresAt: time(credit.expires_at),
    }))
    .sort((a, b) => (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity));
  // As in Codex, an unlisted reset can still be used: the account picks which one.
  return resets.length ? resets : [{ id: "next", title: "Full reset", description: null, expiresAt: null }].slice(0, available);
}

async function codexUsage(registry, signal) {
  const headers = await codexHeaders(registry);
  if (!headers) return null;
  const usage = await request(`${CODEX}/usage`, { headers, signal });
  const extra = Array.isArray(usage?.additional_rate_limits) ? usage.additional_rate_limits : [];
  const credits = usage?.credits;
  const available = finite(usage?.rate_limit_reset_credits?.available_count) ?? 0;
  return {
    plan: text(usage?.plan_type),
    windows: [
      ...codexWindows(usage?.rate_limit),
      ...extra.flatMap((limit) => codexWindows(limit?.rate_limit, text(limit?.limit_name) ? `${text(limit.limit_name)} · ` : "")),
    ],
    balance: credits?.unlimited ? "Unlimited credits" : credits?.has_credits && text(String(credits.balance ?? "")) ? `${credits.balance} credits` : null,
    resets: available > 0 ? await codexResets(headers, signal, available) : [],
  };
}

const redeemMessages = {
  reset: "Usage reset. Your limits are refreshed.",
  nothing_to_reset: "Your usage doesn’t need a reset yet. The reset is still available.",
  no_credit: "That reset is no longer available.",
  already_redeemed: "That reset was already used.",
};

async function redeemCodexReset(registry, credit) {
  const headers = await codexHeaders(registry);
  if (!headers) return { ok: false, message: "Reconnect ChatGPT in Providers, then try again." };
  // ARMETIQ waits 8 seconds for the answer.
  const result = await request(`${CODEX}/rate-limit-reset-credits/consume`, {
    headers,
    signal: AbortSignal.timeout(7_000),
    body: { redeem_request_id: randomUUID(), ...(credit !== "next" && { credit_id: credit }) },
  });
  return { ok: result?.code === "reset", message: redeemMessages[result?.code] ?? "ChatGPT didn’t confirm the reset. Check your usage before trying again." };
}

// How long a reading stays fresh. Claude starts its agent for each reading, so it waits longer.
const sources = {
  ...otherSources,
  "openai-codex": { fresh: 60_000, read: codexUsage },
  "claude-code": {
    fresh: 300_000,
    // Only once Claude is installed: reading usage must never start an install.
    read: (_registry, signal) => (installedAgent("claude-agent-acp") ? fetchClaudeUsage(launchClaude, signal) : null),
  },
};

export default function (pi) {
  // Shared by every engine on this PC, so a new session shows usage at once.
  const cacheFile = isAbsolute(process.env.ARMETIQ_USAGE_FILE ?? "") ? process.env.ARMETIQ_USAGE_FILE : null;
  let memory = {};
  const readCache = () => {
    try {
      const cache = cacheFile ? JSON.parse(readFileSync(cacheFile, "utf8")) : memory;
      return cache && typeof cache === "object" && !Array.isArray(cache) ? cache : {};
    } catch {
      return memory;
    }
  };
  const running = new Map();
  const stopped = new AbortController();
  let ui;
  let connected = new Set();

  function publish() {
    const usage = Object.values(readCache()).filter((entry) => connected.has(entry?.provider));
    ui?.notify(`armetiq-usage:${JSON.stringify(usage)}`);
  }

  function save(provider, usage) {
    memory = { ...readCache(), [provider]: { provider, updatedAt: Date.now(), plan: null, balance: null, resets: [], ...usage } };
    if (!cacheFile) return;
    try {
      const temp = `${cacheFile}.${process.pid}.tmp`;
      writeFileSync(temp, JSON.stringify(memory));
      renameSync(temp, cacheFile);
    } catch {
      // The reading still reaches this session from memory.
    }
  }

  function refresh(registry, providers, force) {
    const cache = readCache();
    for (const provider of providers) {
      const source = sources[provider];
      if (!source || running.has(provider)) continue;
      if (!force && Date.now() - (cache[provider]?.updatedAt ?? 0) < source.fresh) continue;
      const signal = AbortSignal.any([stopped.signal, AbortSignal.timeout(90_000)]);
      running.set(provider, Promise.resolve()
        .then(() => source.read(registry, signal))
        .then((usage) => {
          if (!usage?.windows?.length && !usage?.balance) return;
          save(provider, usage);
          publish();
        })
        .catch(() => {})
        .finally(() => running.delete(provider)));
    }
  }

  function track(ctx) {
    ui = ctx.ui;
    const registry = ctx.modelRegistry;
    try {
      connected = new Set(registry.getAvailable().map((model) => model.provider));
    } catch {
      connected = new Set();
    }
    return registry;
  }

  pi.on("session_start", (_event, ctx) => {
    const registry = track(ctx);
    publish();
    refresh(registry, [...connected], false);
  });
  // A finished run used the active provider, so its reading is likely out of date.
  pi.on("agent_settled", (_event, ctx) => {
    const registry = track(ctx);
    if (ctx.model?.provider) refresh(registry, [ctx.model.provider], false);
  });
  pi.on("session_shutdown", () => stopped.abort());

  pi.registerCommand("armetiq-usage", {
    description: "Refresh provider usage for ARMETIQ",
    handler: async (args, ctx) => {
      const id = args?.trim();
      if (!REQUEST_ID.test(id ?? "")) return;
      const registry = track(ctx);
      publish();
      refresh(registry, [...connected], true);
      ctx.ui.notify(`armetiq-usage-reply:${id}:true`);
    },
  });

  pi.registerCommand("armetiq-usage-reset", {
    description: "Use a banked usage reset",
    handler: async (args, ctx) => {
      const [id, provider, credit] = args?.trim().split(/\s+/) ?? [];
      if (!REQUEST_ID.test(id ?? "")) return;
      let result = { ok: false, message: "This provider has no resets to use." };
      if (provider === "openai-codex" && TOKEN.test(credit ?? "")) {
        const registry = track(ctx);
        try {
          result = await redeemCodexReset(registry, credit);
        } catch {
          result = { ok: false, message: "Could not reach ChatGPT. Check your connection and try again." };
        }
        refresh(registry, [provider], true);
      }
      ctx.ui.notify(`armetiq-usage-reply:${id}:${JSON.stringify(result)}`);
    },
  });
}
