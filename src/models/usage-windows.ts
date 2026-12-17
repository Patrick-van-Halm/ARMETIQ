import type { AgentProfile, ModelSettings } from "../engine/pi-workspace-state";
import type { ProviderUsage, UsageWindow } from "./provider-usage";

/** A provider whose usage the meter shows, with the models that run on it. */
export type UsageTarget = { provider: string; modelIds: string[] };

/**
 * Each provider an agent uses: orchestrator, cases, enabled helpers and quota fallbacks,
 * in that order.
 */
export function agentUsageTargets(profile: AgentProfile): UsageTarget[] {
  const targets = new Map<string, Set<string>>();
  const add = ({ provider, id }: { provider: string; id: string }) => {
    const ids = targets.get(provider) ?? new Set();
    targets.set(provider, ids.add(id));
  };
  for (const role of [profile.orchestrator, ...profile.cases]) {
    add(role);
    if (role.subagent) add(role.subagent);
  }
  for (const { onQuota } of profile.cases)
    if (onQuota?.kind === "fallback") add(onQuota.target);
  return [...targets].map(([provider, ids]) => ({
    provider,
    modelIds: [...ids],
  }));
}

/** The active agent's providers, or undefined while a single model is chosen. */
export function activeAgentUsage(settings: ModelSettings | null) {
  const profile = settings?.agents.find(
    ({ id }) => id === settings.activeAgentId,
  );
  return profile && agentUsageTargets(profile);
}

const leftOf = (window: UsageWindow) => 100 - Math.round(window.usedPercent);
const lowest = (windows: UsageWindow[]) =>
  windows.reduce<UsageWindow | undefined>(
    (low, window) => (!low || leftOf(window) < leftOf(low) ? window : low),
    undefined,
  );

/**
 * Each target's reading and the windows that limit its models. Every model keeps its own
 * weekly limit, so a provider can have several. The rings show the lowest of each kind.
 */
export function usageRows(
  readings: Record<string, ProviderUsage>,
  targets: UsageTarget[],
) {
  const sessions = new Set<UsageWindow>();
  const weeklies = new Set<UsageWindow>();
  const rows = targets.map(({ provider, modelIds }) => {
    const reading = readings[provider];
    for (const id of modelIds.length ? modelIds : [undefined]) {
      const { session, weekly } = meterWindows(reading, id);
      if (session) sessions.add(session);
      if (weekly) weeklies.add(weekly);
    }
    return { provider, reading };
  });
  return {
    rows,
    sessions,
    weeklies,
    session: lowest([...sessions]),
    weekly: lowest([...weeklies]),
  };
}

/** The most used window, which decides when the provider stops answering. */
function tightestWindow(windows: UsageWindow[]) {
  return windows.reduce<UsageWindow | undefined>(
    (top, window) =>
      !top || window.usedPercent > top.usedPercent ? window : top,
    undefined,
  );
}

/** Prefer the model's limit over the account limit for each period. */
export function meterWindows(
  reading: ProviderUsage | undefined,
  modelId: string | undefined,
) {
  const id = ` ${
    modelId
      ?.toLowerCase()
      .match(/[a-z0-9]+/g)
      ?.join(" ") ?? ""
  } `;
  const windows = (reading?.windows ?? []).filter(
    ({ scope }) => scope?.kind !== "model" || id.includes(` ${scope.id} `),
  );
  const choose = (matches: (seconds: number) => boolean) => {
    const candidates = windows.filter(
      ({ periodSeconds, scope }) =>
        scope?.kind !== "resource" &&
        periodSeconds !== null &&
        matches(periodSeconds),
    );
    return (
      tightestWindow(
        candidates.filter(({ scope }) => scope?.kind === "model"),
      ) ?? tightestWindow(candidates)
    );
  };
  const session =
    choose((seconds) => seconds === 18_000) ??
    choose((seconds) => seconds >= 3_600 && seconds < 86_400);
  const weekly = choose((seconds) => seconds === 604_800);
  return {
    session,
    weekly: weekly ?? (session ? undefined : tightestWindow(windows)),
  };
}
