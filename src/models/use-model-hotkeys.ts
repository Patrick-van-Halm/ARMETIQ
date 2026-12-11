import { useEffect, useEffectEvent } from "react";
import { isDialogOpen } from "@/lib/modal";
import { type ModelChoice, modelKey, orderModels } from "./favorite-models";

export const modelHotkeyHint =
  "Ctrl+] / Ctrl+[ cycle favorites · add Shift for all models";

/** The next model in the picker's order, or undefined when the pool is empty. */
function cycleModel(
  pool: ModelChoice[],
  current: string,
  step: 1 | -1,
): ModelChoice | undefined {
  if (!pool.length) return undefined;
  const index = pool.findIndex((model) => modelKey(model) === current);
  const start = index < 0 ? (step > 0 ? -1 : 0) : index;
  return pool[(start + step + pool.length) % pool.length];
}

// Ctrl+M opens the model picker. Ctrl+] and Ctrl+[ cycle favorites; with Shift, every model.
// Physical keys keep the brackets working on keyboard layouts that type other characters there.
export function useModelHotkeys({
  enabled,
  cyclingEnabled,
  models,
  favorites,
  current,
  nameOf,
  openPicker,
  onSelect,
  onNoFavorites,
}: {
  enabled: boolean;
  cyclingEnabled: boolean;
  models: ModelChoice[];
  favorites: string[];
  current: string;
  nameOf: (provider: string) => string;
  openPicker: () => void;
  onSelect: (model: ModelChoice) => void;
  onNoFavorites: () => void;
}) {
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (
      !enabled ||
      event.defaultPrevented ||
      event.isComposing ||
      !(event.ctrlKey || event.metaKey) ||
      event.altKey ||
      isDialogOpen()
    )
      return;
    if (event.code === "KeyM" && !event.shiftKey) {
      event.preventDefault();
      if (!event.repeat) openPicker();
      return;
    }
    if (
      !cyclingEnabled ||
      (event.code !== "BracketRight" && event.code !== "BracketLeft")
    )
      return;
    event.preventDefault();
    const ordered = orderModels(models, nameOf);
    const pool = event.shiftKey
      ? ordered
      : ordered.filter((model) => favorites.includes(modelKey(model)));
    if (!pool.length) return onNoFavorites();
    const next = cycleModel(
      pool,
      current,
      event.code === "BracketRight" ? 1 : -1,
    );
    if (next && modelKey(next) !== current) onSelect(next);
  });
  useEffect(() => {
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
