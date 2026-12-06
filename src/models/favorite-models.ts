import { useSyncExternalStore } from "react";
import type { ModelSettings } from "../engine/pi-workspace-state";
import { desktopPreferences } from "../settings/desktop-preferences";

export type ModelChoice = ModelSettings["models"][number];

const favoritesKey = "armetiq:favorite-models";
const changed = "armetiq:favorite-models-changed";

export const modelKey = (model: { provider: string; id: string }) =>
  `${model.provider}/${model.id}`;

// Cached so useSyncExternalStore gets a stable snapshot between changes.
let cache: string[] | null = null;

function read(): string[] {
  if (cache) return cache;
  try {
    const value: unknown = JSON.parse(
      desktopPreferences.read(favoritesKey) ?? "[]",
    );
    cache = Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    cache = [];
  }
  return cache;
}

function subscribe(onChange: () => void) {
  window.addEventListener(changed, onChange);
  return () => window.removeEventListener(changed, onChange);
}

/** Favorite model keys, shared by every model picker and the cycle shortcuts. */
export function useFavoriteModels(): string[] {
  return useSyncExternalStore(subscribe, read);
}

export function toggleFavoriteModel(key: string) {
  const favorites = read();
  const next = favorites.includes(key)
    ? favorites.filter((item) => item !== key)
    : [...favorites, key];
  desktopPreferences.write(favoritesKey, JSON.stringify(next));
  cache = next;
  window.dispatchEvent(new Event(changed));
}

/** Models grouped by provider name, in the order pickers list them and shortcuts cycle them. */
export function orderModels(
  models: ModelChoice[],
  nameOf: (provider: string) => string,
): ModelChoice[] {
  const providers = [...new Set(models.map((model) => model.provider))].sort(
    (a, b) => nameOf(a).localeCompare(nameOf(b)),
  );
  return providers.flatMap((provider) =>
    models.filter((model) => model.provider === provider),
  );
}
