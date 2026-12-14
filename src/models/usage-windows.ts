import type { ProviderUsage, UsageWindow } from "./provider-usage";

/** The most used window, which decides when the provider stops answering. */
function tightestWindow(windows: UsageWindow[]) {
  return windows.reduce<UsageWindow | undefined>(
    (top, window) =>
      !top || window.usedPercent > top.usedPercent ? window : top,
    undefined,
  );
}

/** "Fable" from "Weekly · Fable"; "" for a label without a scope. */
const scope = (window: UsageWindow) =>
  window.label.split("·").slice(1).join("·").trim().toLowerCase();

/**
 * The windows the usage meter draws: the 5-hour limit and the weekly limit that applies
 * to `modelId`. A model-specific weekly window (e.g. "Weekly · Fable") wins when the
 * model id names it; otherwise the general one ("Weekly · all models").
 */
export function meterWindows(
  reading: ProviderUsage | undefined,
  modelId: string | undefined,
) {
  const windows = reading?.windows ?? [];
  const session =
    windows.find((window) => /\b5-hour\b/i.test(window.label)) ??
    windows.find((window) => /\bhour\b/i.test(window.label));
  const weeks = windows.filter((window) => /week/i.test(window.label));
  const id = modelId?.toLowerCase() ?? "";
  const specific = weeks.find((window) => {
    const name = scope(window);
    return name && name !== "all models" && id.includes(name);
  });
  const general =
    weeks.find((window) => scope(window) === "all models") ??
    weeks.find((window) => !scope(window));
  const weekly = specific ?? general ?? weeks[0];
  return {
    session,
    weekly: weekly ?? (session ? undefined : tightestWindow(windows)),
  };
}
