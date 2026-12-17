import { useEffect, useState } from "react";
import type { ProviderEntry } from "../engine/pi-workspace-state";

export function useProviderCatalog(
  ready: boolean,
  modelCount: number,
  listProviders: () => Promise<ProviderEntry[]>,
  revision = 0,
) {
  const [catalog, setCatalog] = useState<ProviderEntry[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh when models or the provider connection change
  useEffect(() => {
    if (!ready) return;
    let current = true;
    listProviders().then(
      (entries) => {
        if (current) setCatalog(entries);
      },
      () => {
        if (current) setCatalog([]);
      },
    );
    return () => {
      current = false;
    };
  }, [ready, modelCount, listProviders, revision]);
  return catalog;
}

/** Display names for provider IDs; falls back to the ID until the catalog loads. */
export function providerNameLookup(catalog: ProviderEntry[]) {
  return (id: string) => catalog.find((entry) => entry.id === id)?.name ?? id;
}

export function useProviderNames(
  ready: boolean,
  modelCount: number,
  listProviders: () => Promise<ProviderEntry[]>,
) {
  return providerNameLookup(
    useProviderCatalog(ready, modelCount, listProviders),
  );
}
