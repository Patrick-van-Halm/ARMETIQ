// Plan usage readers for providers that report it with the credential Pi already holds.
// Each returns { plan, windows, balance } or null. The endpoints are the providers' own
// account APIs; some are undocumented, so callers treat any failure as "no reading".

export const text = (value) => (typeof value === "string" && value.trim() ? value.trim() : null);
export const finite = (value) => (typeof value === "number" && Number.isFinite(value) ? value : null);
export const time = (value) => {
  if (finite(value) !== null) return value;
  const at = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(at) ? at : null;
};
const percent = (value) => Math.max(0, Math.min(100, value));

export function codexAccount(token) {
  if (typeof token !== "string" || token.startsWith("sk-") || token.split(".").length !== 3) return null;
  try {
    const claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
    const auth = claims?.["https://api.openai.com/auth"];
    const id = auth?.chatgpt_account_id;
    return typeof id === "string" && /^[a-z0-9-]{1,128}$/i.test(id)
      ? { id, identity: [id, auth.chatgpt_user_id ?? auth.user_id ?? claims.sub ?? token] }
      : null;
  } catch {
    // Unreadable claims are not a verified absence of account capabilities.
    return undefined;
  }
}

export async function request(url, { headers, signal, body, timeout = 15_000 }) {
  const response = await fetch(url, {
    method: body ? "POST" : "GET",
    headers: body ? { ...headers, "Content-Type": "application/json" } : headers,
    body: body && JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
  });
  if (!response.ok) throw new Error(`The usage request failed (${response.status}).`);
  return response.json();
}

// The provider's resolved credential, used only when its models are served from `origin`,
// so a custom endpoint's key never reaches the provider's account API.
export async function providerKey(registry, provider, origin, model = registry.getAvailable().find((item) => item.provider === provider)) {
  if (model?.provider !== provider) return null;
  const auth = await registry.getApiKeyAndHeaders(model);
  if (!auth?.ok || typeof auth.apiKey !== "string" || !auth.apiKey) return null;
  try {
    return new URL(auth.baseUrl ?? model.baseUrl).origin === origin ? auth.apiKey : null;
  } catch {
    return null;
  }
}

const units = { minute: 60, hour: 3_600, day: 86_400, week: 604_800, month: 2_592_000 };

export const usageWindow = (label, usedPercent, resetsAt, periodSeconds = null, scope = null) =>
  ({ label, usedPercent, resetsAt, periodSeconds, scope });

export const usageScope = (kind, name) => {
  const id = name?.toLowerCase().match(/[a-z0-9]+/g)?.join(" ");
  return id && id !== "all models" ? { kind, id } : null;
};

export function windowLabel(seconds) {
  if (seconds === 18_000) return "5-hour limit";
  if (seconds === units.week) return "Weekly limit";
  if (seconds >= 2_419_200 && seconds <= 2_678_400) return "Monthly limit";
  if (seconds % 86_400 === 0) return `${seconds / 86_400}-day limit`;
  return `${Math.max(1, Math.round(seconds / 3_600))}-hour limit`;
}

// GitHub Copilot reports its quotas against the GitHub sign-in, which Pi keeps as the refresh
// token; the short-lived Copilot token it uses for chat is not accepted there.
async function copilotAuth(registry, signal) {
  const store = registry.runtime?.credentials?.store;
  const credential = await store?.read?.("github-copilot", { signal });
  const token = credential?.type === "oauth" ? credential.refresh : null;
  if (typeof token !== "string" || !/^[\w.-]{10,512}$/.test(token)) return null;
  const domain = text(credential.enterpriseUrl)?.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (domain && !/^[a-z0-9.-]+$/i.test(domain)) return null;
  const host = domain ? `api.${domain}` : "api.github.com";
  return { host, token, identity: [host, token] };
}

async function copilot({ host, token }, signal) {
  const user = await request(`https://${host}/copilot_internal/user`, {
    headers: {
      Authorization: `token ${token}`,
      Accept: "application/json",
      "Editor-Version": "vscode/1.99.0",
      "User-Agent": "GitHubCopilotChat/0.26.7",
    },
    signal,
  });
  const resetsAt = time(user?.quota_reset_date_utc) ?? time(user?.quota_reset_date);
  const labels = { premium_interactions: "Premium requests", chat: "Chat", completions: "Completions" };
  const windows = Object.entries(labels).flatMap(([key, label]) => {
    const quota = user?.quota_snapshots?.[key];
    const left = finite(quota?.percent_remaining);
    return quota && !quota.unlimited && left !== null
      ? [usageWindow(label, percent(100 - left), resetsAt, units.month, usageScope("resource", key))]
      : [];
  });
  return windows.length ? { plan: text(user?.copilot_plan), windows } : null;
}

function kimiWindow(detail, label, seconds = null) {
  const limit = Number(detail?.limit);
  const used = detail?.used !== undefined ? Number(detail.used) : limit - Number(detail?.remaining);
  if (!(limit > 0) || !Number.isFinite(used)) return [];
  const reset = detail.resetTime ?? detail.reset_time ?? detail.resetAt ?? detail.reset_at;
  return [usageWindow(label, percent((used / limit) * 100), time(reset), seconds)];
}

// aislop-ignore-next-line ai-slop/hardcoded-url -- Kimi Code serves its models and usage from this host
const KIMI = "https://api.kimi.com";

async function kimi({ key }, signal) {
  const usage = await request(`${KIMI}/coding/v1/usages`, { headers: { Authorization: `Bearer ${key}` }, signal });
  const windows = (Array.isArray(usage?.limits) ? usage.limits : []).flatMap((limit) => {
    const unit = String(limit?.window?.timeUnit ?? "").replace(/^TIME_UNIT_/, "").toLowerCase();
    const seconds = Number(limit?.window?.duration) * (units[unit] ?? NaN);
    const period = finite(seconds);
    return kimiWindow(limit?.detail, period === null ? "Usage limit" : windowLabel(period), period);
  });
  windows.push(...kimiWindow(usage?.usage, "Weekly limit", units.week));
  return windows.length ? { windows } : null;
}

// Z.AI unit codes: 3 hours, 4 days, 5 weeks, 6 months.
const zaiUnits = { 3: units.hour, 4: units.day, 5: units.week, 6: units.month };

function zai(origin) {
  return async ({ key }, signal) => {
    const quota = await request(`${origin}/api/monitor/usage/quota/limit`, { headers: { Authorization: key }, signal });
    const windows = (Array.isArray(quota?.data?.limits) ? quota.data.limits : []).flatMap((limit) => {
      const used = finite(limit?.percentage);
      if (used === null) return [];
      const seconds = finite((zaiUnits[limit.unit] ?? NaN) * Number(limit.number));
      const span = seconds === null ? "Usage limit" : windowLabel(seconds);
      const tools = limit.type === "TIME_LIMIT";
      return [usageWindow(tools ? `Tool calls · ${span}` : span, percent(used), time(limit.nextResetTime), seconds,
        tools ? usageScope("resource", "Tool calls") : null)];
    });
    return windows.length ? { plan: text(quota?.data?.level), windows } : null;
  };
}

// aislop-ignore-next-line ai-slop/hardcoded-url -- OpenRouter's API host
const OPENROUTER = "https://openrouter.ai";

// A capped OpenRouter key reports how much of its credit limit is left.
async function openRouter({ key }, signal) {
  const { data } = await request(`${OPENROUTER}/api/v1/key`, { headers: { Authorization: `Bearer ${key}` }, signal });
  const limit = finite(data?.limit);
  const left = finite(data?.limit_remaining);
  if (!limit || left === null) return null;
  const [period, seconds] = { daily: ["Daily", units.day], weekly: ["Weekly", units.week], monthly: ["Monthly", units.month] }[data.limit_reset] ?? ["Key", null];
  return {
    windows: [usageWindow(`${period} credit limit`, percent(((limit - left) / limit) * 100),
      time(data.effective_budget?.resets_at), seconds,
      usageScope("resource", "credits"))],
    balance: `$${left.toFixed(2)} of $${limit.toFixed(2)} left`,
  };
}

function keySource(provider, origin, fresh, read) {
  return {
    fresh,
    read,
    async auth(registry) {
      const key = await providerKey(registry, provider, origin);
      return key ? { key, identity: [origin, key] } : null;
    },
  };
}

// aislop-ignore-next-line ai-slop/hardcoded-url -- Z.AI global API host
const ZAI = "https://api.z.ai";
// aislop-ignore-next-line ai-slop/hardcoded-url -- Z.AI China API host
const ZAI_CN = "https://open.bigmodel.cn";
export const otherSources = {
  "github-copilot": { fresh: 300_000, auth: copilotAuth, read: copilot },
  "kimi-coding": keySource("kimi-coding", KIMI, 120_000, kimi),
  zai: keySource("zai", ZAI, 120_000, zai(ZAI)),
  "zai-coding-cn": keySource("zai-coding-cn", ZAI_CN, 120_000, zai(ZAI_CN)),
  openrouter: keySource("openrouter", OPENROUTER, 300_000, openRouter),
};
