import { invoke } from "@tauri-apps/api/core";
import { useEffect, useEffectEvent, useLayoutEffect, useState } from "react";
import { errorText } from "../engine/pi-events";
import {
  favoriteFolders,
  folderAccessTimes,
  recentFolders,
} from "./recent-folders";
import type { Stack } from "./stack/stack-members";
import { stackHistory } from "./stack-favorites";

/** Recent, favorite and saved-stack data behind the workspace menu. */
export function useWorkspaceMenuData(
  anchor: HTMLElement,
  closing: boolean,
  onLoadError: (message: string) => void,
) {
  const [folders, setFolders] = useState(recentFolders);
  const [favorites, setFavorites] = useState(favoriteFolders);
  const [accessTimes, setAccessTimes] = useState(folderAccessTimes);
  const [stacks, setStacks] = useState<Stack[] | null>(null);
  const [stackPreferences, setStackPreferences] = useState(stackHistory);

  const reportLoadError = useEffectEvent(onLoadError);
  const refreshFolders = () => {
    setFolders(recentFolders());
    setFavorites(favoriteFolders());
    setAccessTimes(folderAccessTimes());
  };

  // The menu stays mounted while it animates out, so reopening must reset it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: also reset when the menu moves to another anchor
  useLayoutEffect(() => {
    if (closing) return;
    // aislop-ignore-next-line react/set-state-in-effect -- the menu stays mounted while animating out, so reopening resets it
    setFolders(recentFolders());
    setFavorites(favoriteFolders());
    setAccessTimes(folderAccessTimes());
    setStackPreferences(stackHistory());
    setStacks(null);
  }, [anchor, closing]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reopening at a different anchor also clears the saved list
  useEffect(() => {
    if (closing) return;
    let current = true;
    void invoke<Stack[]>("list_stacks").then(
      (items) => {
        if (current) setStacks(items);
      },
      (error) => {
        if (!current) return;
        setStacks([]);
        reportLoadError(errorText(error, "Could not load saved stacks."));
      },
    );
    return () => {
      current = false;
    };
  }, [anchor, closing]);

  return {
    folders,
    setFolders,
    favorites,
    setFavorites,
    accessTimes,
    setAccessTimes,
    stacks,
    setStacks,
    stackPreferences,
    setStackPreferences,
    refreshFolders,
  };
}
