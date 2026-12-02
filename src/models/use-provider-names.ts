import { useEffect, useState } from "react";
import type { ProviderEntry } from "../engine/pi-workspace-state";

/** Display names for provider IDs; falls back to the ID until the catalog loads. */
export function useProviderNames(
  ready: boolean,
  providerCount: number,
  listProviders: () => Promise<ProviderEntry[]>,
) {
  const [catalog, setCatalog] = useState<ProviderEntry[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reload names when connected providers change
  useEffect(() => {
    if (!ready) return;
    let current = true;
    listProviders().then(
      (entries) => {
        if (current) setCatalog(entries);
      },
      // Pickers keep showing provider IDs, which still identify each group.
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [ready, providerCount, listProviders]);
  return (id: string) => catalog.find((entry) => entry.id === id)?.name ?? id;
}
