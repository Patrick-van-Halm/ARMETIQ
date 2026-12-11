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
export async function providerKey(registry, provider, origin) {
  const model = registry.getAvailable().find((item) => item.provider === provider);
  if (!model) return null;
  const auth = await registry.getApiKeyAndHeaders(model);
  if (!auth?.ok || typeof auth.apiKey !== "string" || !auth.apiKey) return null;
  try {
    return new URL(auth.baseUrl ?? model.baseUrl).origin === origin ? auth.apiKey : null;
  } catch {
    return null;
  }
}

const units = { minute: 60, hour: 3_600, day: 86_400, week: 604_800, month: 2_592_000 };

export function windowLabel(seconds) {
  if (seconds === 18_000) return "5-hour limit";
  if (seconds === units.week) return "Weekly limit";
  if (seconds >= 2_419_200 && seconds <= 2_678_400) return "Monthly limit";
  if (seconds % 86_400 === 0) return `${seconds / 86_400}-day limit`;
  return `${Math.max(1, Math.round(seconds / 3_600))}-hour limit`;
}

// GitHub Copilot reports its quotas against the GitHub sign-in, which Pi keeps as the refresh
// token; the short-lived Copilot token it uses for chat is not accepted there.
async function copilot(registry, signal) {
  const store = registry.runtime?.credentials?.store;
  const credential = await store?.read?.("github-copilot", { signal });
  const token = credential?.type === "oauth" ? credential.refresh : null;
  if (typeof token !== "string" || !/^[\w.-]{10,512}$/.test(token)) return null;
  const domain = text(credential.enterpriseUrl)?.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (domain && !/^[a-z0-9.-]+$/i.test(domain)) return null;
  const host = domain ? `api.${domain}` : "api.github.com";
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
    return quota && !quota.unlimited && left !== null ? [{ label, usedPercent: percent(100 - left), resetsAt }] : [];
  });
  return windows.length ? { plan: text(user?.copilot_plan), windows } : null;
}

function kimiWindow(detail, label) {
  const limit = Number(detail?.limit);
  const used = detail?.used !== undefined ? Number(detail.used) : limit - Number(detail?.remaining);
  if (!(limit > 0) || !Number.isFinite(used)) return [];
  const reset = detail.resetTime ?? detail.reset_time ?? detail.resetAt ?? detail.reset_at;
  return [{ label, usedPercent: percent((used / limit) * 100), resetsAt: time(reset) }];
}

// aislop-ignore-next-line ai-slop/hardcoded-url -- Kimi Code serves its models and usage from this host
const KIMI = "https://api.kimi.com";

async function kimi(registry, signal) {
  const key = await providerKey(registry, "kimi-coding", KIMI);
  if (!key) return null;
  const usage = await request(`${KIMI}/coding/v1/usages`, { headers: { Authorization: `Bearer ${key}` }, signal });
  const windows = (Array.isArray(usage?.limits) ? usage.limits : []).flatMap((limit) => {
    const unit = String(limit?.window?.timeUnit ?? "").replace(/^TIME_UNIT_/, "").toLowerCase();
    const seconds = Number(limit?.window?.duration) * (units[unit] ?? NaN);
    return kimiWindow(limit?.detail, Number.isFinite(seconds) ? windowLabel(seconds) : "Usage limit");
  });
  windows.push(...kimiWindow(usage?.usage, "Weekly limit"));
  return windows.length ? { windows } : null;
}

// Z.AI unit codes: 3 hours, 4 days, 5 weeks, 6 months.
const zaiUnits = { 3: units.hour, 4: units.day, 5: units.week, 6: units.month };

function zai(provider, origin) {
  return async (registry, signal) => {
    const key = await providerKey(registry, provider, origin);
    if (!key) return null;
    const quota = await request(`${origin}/api/monitor/usage/quota/limit`, { headers: { Authorization: key }, signal });
    const windows = (Array.isArray(quota?.data?.limits) ? quota.data.limits : []).flatMap((limit) => {
      const used = finite(limit?.percentage);
      if (used === null) return [];
      const seconds = (zaiUnits[limit.unit] ?? NaN) * Number(limit.number);
      const span = Number.isFinite(seconds) ? windowLabel(seconds) : "Usage limit";
      const label = limit.type === "TIME_LIMIT" ? `Tool calls · ${span}` : span;
      return [{ label, usedPercent: percent(used), resetsAt: time(limit.nextResetTime) }];
    });
    return windows.length ? { plan: text(quota?.data?.level), windows } : null;
  };
}

// aislop-ignore-next-line ai-slop/hardcoded-url -- OpenRouter's API host
const OPENROUTER = "https://openrouter.ai";

// A capped OpenRouter key reports how much of its credit limit is left.
async function openRouter(registry, signal) {
  const key = await providerKey(registry, "openrouter", OPENROUTER);
  if (!key) return null;
  const { data } = await request(`${OPENROUTER}/api/v1/key`, { headers: { Authorization: `Bearer ${key}` }, signal });
  const limit = finite(data?.limit);
  const left = finite(data?.limit_remaining);
  if (!limit || left === null) return null;
  const period = { daily: "Daily", weekly: "Weekly", monthly: "Monthly" }[data.limit_reset] ?? "Key";
  return {
    windows: [{
      label: `${period} credit limit`,
      usedPercent: percent(((limit - left) / limit) * 100),
      resetsAt: time(data.effective_budget?.resets_at),
    }],
    balance: `$${left.toFixed(2)} of $${limit.toFixed(2)} left`,
  };
}

export const otherSources = {
  "github-copilot": { fresh: 300_000, read: copilot },
  "kimi-coding": { fresh: 120_000, read: kimi },
  // aislop-ignore-next-line ai-slop/hardcoded-url -- Z.AI global API host
  zai: { fresh: 120_000, read: zai("zai", "https://api.z.ai") },
  // aislop-ignore-next-line ai-slop/hardcoded-url -- Z.AI China API host
  "zai-coding-cn": { fresh: 120_000, read: zai("zai-coding-cn", "https://open.bigmodel.cn") },
  openrouter: { fresh: 300_000, read: openRouter },
};
