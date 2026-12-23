import { createHash, randomUUID } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { isAbsolute } from "node:path";
import { installedAgent } from "./acp-agents.js";
import { claudeUsageAuth, fetchClaudeUsage } from "./claude-usage.js";
import { codexAccount, finite, otherSources, providerKey, request, text, time, usageScope, usageWindow, windowLabel } from "./usage-sources.js";

// Plan usage for each connected provider that reports it: limit windows with their resets,
// credit balances, and Codex's banked resets. Any failure keeps the last known reading.

// aislop-ignore-next-line ai-slop/hardcoded-url -- ChatGPT account API used by Codex, same in every environment
const CODEX = "https://chatgpt.com/backend-api/wham";
const REQUEST_ID = /^armetiq-settings-[0-9a-f-]{36}$/;
const TOKEN = /^[\w.:-]{1,256}$/;

const fingerprint = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

async function codexAuth(registry, model) {
  // aislop-ignore-next-line ai-slop/hardcoded-url -- Codex models are served from chatgpt.com
  const token = await providerKey(registry, "openai-codex", "https://chatgpt.com", model);
  const account = codexAccount(token);
  return account ? { headers: { Authorization: `Bearer ${token}`, "ChatGPT-Account-ID": account.id }, identity: account.identity } : null;
}

const usageFile = () => isAbsolute(process.env.ARMETIQ_USAGE_FILE ?? "") ? process.env.ARMETIQ_USAGE_FILE : null;
export const usageSourceId = () => fingerprint([hostname(), homedir(), usageFile()]);

function readUsageCache(path) {
  const cache = path ? JSON.parse(readFileSync(path, "utf8")) : null;
  return cache && typeof cache === "object" && !Array.isArray(cache) ? cache : null;
}

export function usageRevision(provider) {
  try {
    return readUsageCache(usageFile())?.[provider]?.revision ?? null;
  } catch {
    return null;
  }
}

// aislop-ignore-next-line ai-slop/hardcoded-url -- The account API only applies to the hosted Codex endpoint.
const hostedCodexModel = (model) => model?.provider === "openai-codex" && model.baseUrl?.replace(/\/+$/, "") === "https://chatgpt.com/backend-api";

const codexMessage = /^You have hit your ChatGPT usage limit(?: \([^()]+ plan\))?\.(?: Try again in ~(\d+) min\.)?$/i;
const normalizedQuota = (value) => value && typeof value === "object" && !Array.isArray(value);

export function quotaEvidence(model, failure) {
  if (!failure || failure.provider !== model.provider || failure.model !== model.id || typeof failure.errorMessage !== "string") return;
  const { errorMessage, armetiqQuota } = failure;
  if (model.provider === "claude-code" && errorMessage.startsWith("Claude quota exceeded.")) {
    // Older ACP replies may have a banner but no metadata. Only workers consult cached limits.
    const hours = errorMessage.match(/\b(\d{1,2})[- ]hour limit\b/i)?.[1];
    const period = hours ? Number(hours) * 3_600 : /\bweekly limit\b/i.test(errorMessage) ? 604_800 : null;
    return { confirmed: true, resetsAt: armetiqQuota?.resetsAt, period, approximateModelScope: true };
  }
  if (normalizedQuota(armetiqQuota)) return { confirmed: true, resetsAt: armetiqQuota.resetsAt };
  // Unlike a generic 429, this Codex error explicitly identifies the usage limit.
  if (hostedCodexModel(model) && /^Codex error: The usage limit has been reached\.?$/i.test(errorMessage)) {
    return { confirmed: true, probeAccount: readCodexLimitWindows };
  }
  // Pi currently uses this error text for generic JSON 429 responses too.
  const codex = hostedCodexModel(model) && errorMessage.match(codexMessage);
  if (codex) return { confirmed: false, minutes: codex[1], probeAccount: readCodexLimitWindows };
}

export async function captureQuotaAccount(registry, model) {
  // Only Codex requires a separate account endpoint to corroborate a chat error.
  if (!hostedCodexModel(model)) return;
  const auth = await codexAuth(registry, model);
  return auth ? fingerprint(auth.identity) : null;
}

function codexWindows(limit, name, extra = false) {
  const scope = name ? usageScope("model", name) : extra ? usageScope("resource", "additional limits") : null;
  return [limit?.primary_window, limit?.secondary_window]
    .filter((window) => finite(window?.used_percent) !== null && finite(window.limit_window_seconds))
    .map((window) => usageWindow(
      (name ? `${name} · ` : "") + windowLabel(window.limit_window_seconds),
      window.used_percent, finite(window.reset_at) && window.reset_at * 1_000, window.limit_window_seconds, scope,
    ));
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

async function readCodexUsage(registry, signal, model, expectedAccount) {
  signal.throwIfAborted();
  const auth = await codexAuth(registry, model);
  signal.throwIfAborted();
  if (!auth || (expectedAccount !== undefined && expectedAccount !== fingerprint(auth.identity))) return null;
  return request(`${CODEX}/usage`, { headers: auth.headers, signal });
}

function codexUsageWindows(usage, requireScope = false) {
  const extra = Array.isArray(usage?.additional_rate_limits) ? usage.additional_rate_limits : [];
  return [
    ...codexWindows(usage?.rate_limit),
    ...extra.flatMap((limit) => {
      const scope = text(limit?.limit_name);
      if (!scope && requireScope) return [];
      return codexWindows(limit?.rate_limit, scope, true);
    }),
  ];
}

// Quota recovery only needs the rate windows. It must not list or redeem reset credits.
async function readCodexLimitWindows(registry, model, signal, expectedAccount) {
  const stop = AbortSignal.any([signal, AbortSignal.timeout(5_000)]);
  let cancel;
  try {
    stop.throwIfAborted();
    const cancelled = new Promise((_, reject) => {
      cancel = () => reject(stop.reason);
      stop.addEventListener("abort", cancel, { once: true });
    });
    const result = await Promise.race([readCodexUsage(registry, stop, model, expectedAccount), cancelled]);
    return result ? codexUsageWindows(result, true) : [];
  } finally {
    if (cancel) stop.removeEventListener("abort", cancel);
  }
}

async function codexUsage({ headers }, signal) {
  const usage = await request(`${CODEX}/usage`, { headers, signal });
  const credits = usage?.credits;
  const available = finite(usage?.rate_limit_reset_credits?.available_count) ?? 0;
  return {
    plan: text(usage?.plan_type),
    windows: codexUsageWindows(usage),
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

async function redeemCodexReset({ headers }, credit) {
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
  "openai-codex": { fresh: 60_000, supportsResets: true, auth: (registry) => codexAuth(registry), read: codexUsage },
  "claude-code": {
    fresh: 300_000,
    // Hover may launch an agent. Keep it opt-in and throttle repeated focus changes.
    hoverRefreshMs: 30_000,
    // Only once Claude is installed: reading usage must never start an install.
    async auth(_registry, signal) {
      if (!installedAgent("claude-agent-acp")) return null;
      const { launchClaude } = await import("./claude-agent.js");
      return claudeUsageAuth(await launchClaude(signal), signal);
    },
    read: fetchClaudeUsage,
  },
};

export default function (pi) {
  // Shared only by engines on this host. A disk reading is never published before checking
  // the current credential. Fingerprints and cache revisions never leave the extension.
  const cacheFile = usageFile();
  const sourceId = usageSourceId();
  let memory = {};
  const readCache = () => {
    try {
      return readUsageCache(cacheFile) ?? memory;
    } catch {
      return memory;
    }
  };
  const readings = new Map();
  const running = new Map();
  let ui;

  function publish(provider, { refreshing = false, failed = false, connected = true, invalidated = false } = {}) {
    const entry = readings.get(provider);
    const reading = entry ? { provider, updatedAt: entry.updatedAt, plan: entry.plan,
      balance: entry.balance, windows: entry.windows, resets: entry.resets } : null;
    ui?.notify(`armetiq-usage:${JSON.stringify({
      sourceId, provider, reading, refreshing, failed, connected, invalidated,
      revision: (entry ? entry.revision : readCache()[provider]?.revision) ?? null,
      supportsResets: sources[provider]?.supportsResets,
      hoverRefreshMs: sources[provider]?.hoverRefreshMs, publishedAt: Date.now(),
    })}`);
  }

  function save(provider, entry) {
    memory = { ...readCache(), [provider]: entry };
    if (!cacheFile) return;
    try {
      const temp = `${cacheFile}.${process.pid}.tmp`;
      writeFileSync(temp, JSON.stringify(memory));
      renameSync(temp, cacheFile);
    } catch {
      // The reading still reaches this session from memory.
    }
  }

  function clear(provider) {
    const controller = running.get(provider);
    running.delete(provider);
    controller?.abort();
    readings.delete(provider);
    const revision = randomUUID();
    save(provider, { revision });
    return revision;
  }

  function refresh(ctx, providers, force) {
    ui = ctx.ui;
    const registry = ctx.modelRegistry;
    const connected = new Set(registry.getAvailable().map((model) => model.provider));
    for (const provider of providers) {
      if (!Object.hasOwn(sources, provider)) continue;
      const source = sources[provider];
      if (!connected.has(provider)) {
        const invalidated = readings.has(provider) || running.has(provider);
        if (invalidated) clear(provider);
        publish(provider, { connected: false, invalidated });
        continue;
      }
      if (running.has(provider)) continue;
      const initial = readCache()[provider];
      const previous = readings.get(provider);
      const stillCurrent = previous && previous.revision === initial?.revision && previous.account === initial?.account;
      if (!stillCurrent) readings.delete(provider);
      if (!force && stillCurrent && Date.now() - previous.updatedAt < source.fresh) continue;
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(90_000)]);
      const finish = (status) => {
        if (running.get(provider) !== controller) return;
        running.delete(provider);
        publish(provider, status);
      };
      let revision = initial?.revision;
      let verified = false;
      const current = () => readCache()[provider]?.revision === revision;
      running.set(provider, controller);
      publish(provider, { refreshing: true });
      signal.addEventListener("abort", () => {
        if (running.get(provider) !== controller) return;
        if (!verified || !current()) readings.delete(provider);
        finish({ failed: true });
      }, { once: true });
      void (async () => {
        try {
          const auth = await source.auth(registry, signal);
          signal.throwIfAborted();
          if (!current()) {
            readings.delete(provider);
            return finish({});
          }
          if (!auth) {
            if (previous || initial?.account) clear(provider);
            else running.delete(provider);
            return publish(provider, { connected: false, invalidated: Boolean(previous || initial?.account) });
          }
          const account = fingerprint([provider, auth.identity]);
          const cached = previous?.account === account && previous.revision === revision ? previous : initial;
          if (cached?.account === account && Array.isArray(cached.windows)) readings.set(provider, cached);
          else readings.delete(provider);
          const changed = Boolean((previous?.account && previous.account !== account) || (initial?.account && initial.account !== account));
          if (changed) {
            revision = randomUUID();
            save(provider, { revision });
          }
          verified = true;
          if (!force && readings.has(provider) && Date.now() - readings.get(provider).updatedAt < source.fresh) return finish({});
          publish(provider, { refreshing: true, invalidated: changed });
          const usage = await source.read(auth, signal);
          signal.throwIfAborted();
          if (!current()) {
            readings.delete(provider);
            return finish({});
          }
          if (usage?.windows?.length || usage?.balance) {
            const entry = { provider, account, revision, updatedAt: Date.now(), plan: null, balance: null, resets: [], ...usage };
            readings.set(provider, entry);
            save(provider, entry);
          }
          finish({});
        } catch {
          if (running.get(provider) !== controller) return;
          if (!verified || !current()) readings.delete(provider);
          finish({ failed: true });
        }
      })();
    }
  }

  pi.events.on("armetiq:usage-auth-changed", ({ provider }) => {
    if (!Object.hasOwn(sources, provider)) return;
    clear(provider);
    publish(provider, { connected: false, invalidated: true });
  });
  pi.on("session_start", (_event, ctx) => refresh(ctx, Object.keys(sources), false));
  // A finished run used the active provider, so its reading is likely out of date.
  pi.on("agent_settled", (_event, ctx) => {
    if (ctx.model?.provider) refresh(ctx, [ctx.model.provider], false);
  });
  pi.on("session_shutdown", () => {
    const pending = [...running.values()];
    running.clear();
    for (const controller of pending) controller.abort();
  });

  pi.registerCommand("armetiq-usage", {
    description: "Refresh provider usage for ARMETIQ",
    handler: async (args, ctx) => {
      const [id, ...providers] = args?.trim().split(/\s+/) ?? [];
      if (!REQUEST_ID.test(id ?? "")) return;
      refresh(ctx, providers.length ? providers : Object.keys(sources), true);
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
        try {
          const auth = await codexAuth(ctx.modelRegistry);
          const reading = readings.get(provider);
          if (auth && reading?.account === fingerprint([provider, auth.identity]) && reading.revision === readCache()[provider]?.revision) {
            result = await redeemCodexReset(auth, credit);
          } else {
            result = { ok: false, message: "Your ChatGPT account changed. Refresh usage before using a reset." };
          }
        } catch {
          result = { ok: false, message: "Could not reach ChatGPT. Check your connection and try again." };
        }
        refresh(ctx, [provider], true);
      }
      ctx.ui.notify(`armetiq-usage-reply:${id}:${JSON.stringify(result)}`);
    },
  });
}
