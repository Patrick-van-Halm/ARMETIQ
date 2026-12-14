export type ReferenceWarning = "changed" | "unavailable";

export function observeReferenceStamps(
  paths: readonly string[],
  stamps: readonly unknown[],
  baseline: Map<string, string>,
) {
  const warnings = new Map<string, ReferenceWarning>();
  for (const [index, path] of paths.entries()) {
    const stamp = stamps[index];
    if (stamp === null) {
      warnings.set(path, "unavailable");
    } else if (typeof stamp === "string") {
      const first = baseline.get(path);
      if (first === undefined) baseline.set(path, stamp);
      else if (first !== stamp) warnings.set(path, "changed");
    }
  }
  return warnings;
}
