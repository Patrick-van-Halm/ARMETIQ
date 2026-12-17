import type { Viewport } from "@xyflow/react";
import { useEffect, useState } from "react";
import { desktopPreferences } from "@/settings/desktop-preferences";
import { type GraphScope, graphScopes } from "./workspace-graph-model";

export const apiFilters = [
  ["all", "Any API status"],
  ["unlinked", "Unlinked APIs"],
  ["no-provider", "Missing provider"],
  ["no-consumer", "No consumer"],
  ["ambiguous", "Multiple providers"],
] as const;
export type ApiFilter = (typeof apiFilters)[number][0];

export type CameraLocation = {
  focus: string;
  viewport: Viewport | null;
};

export type GraphView = "cards" | "map";

export type GraphSettings = {
  view: GraphView;
  scope: GraphScope;
  query: string;
  selectedIds: string[];
  apiFilter: ApiFilter;
  hideExternal: boolean;
};

export type GraphLocation = GraphSettings & CameraLocation;

const defaults: GraphLocation = {
  view: "cards",
  scope: "repository",
  query: "",
  selectedIds: [],
  apiFilter: "all",
  hideExternal: false,
  focus: "",
  viewport: null,
};

function isViewport(value: unknown): value is Viewport {
  return (
    !!value &&
    typeof value === "object" &&
    "x" in value &&
    typeof value.x === "number" &&
    Number.isFinite(value.x) &&
    "y" in value &&
    typeof value.y === "number" &&
    Number.isFinite(value.y) &&
    "zoom" in value &&
    typeof value.zoom === "number" &&
    value.zoom >= 0.025 &&
    value.zoom <= 3
  );
}

function readLocation(key: string): GraphLocation {
  try {
    const raw: unknown = JSON.parse(desktopPreferences.read(key) ?? "null");
    if (!raw || typeof raw !== "object") return defaults;
    const value = raw as Partial<Record<keyof GraphLocation, unknown>>;
    return {
      view: value.view === "map" ? "map" : "cards",
      scope:
        graphScopes.find(({ id }) => id === value.scope)?.id ?? defaults.scope,
      query: typeof value.query === "string" ? value.query : "",
      selectedIds: Array.isArray(value.selectedIds)
        ? value.selectedIds.filter(
            (id: unknown): id is string => typeof id === "string",
          )
        : [],
      apiFilter:
        apiFilters.find(([id]) => id === value.apiFilter)?.[0] ?? "all",
      hideExternal: value.hideExternal === true,
      focus: typeof value.focus === "string" ? value.focus : "",
      viewport: isViewport(value.viewport) ? value.viewport : null,
    };
  } catch {
    return defaults;
  }
}

/** CodeGraphView remounts on project changes, so state is never written to another project's key. */
export function useInitialGraphLocation(root: string) {
  const key = `armetiq:code-graph:${root}`;
  const [initial] = useState(() => readLocation(key));
  return { key, initial };
}

export function useRememberGraphLocation(key: string, value: GraphLocation) {
  const serialized = JSON.stringify(value);
  useEffect(() => {
    if (desktopPreferences.read(key) !== serialized) {
      desktopPreferences.write(key, serialized);
    }
  }, [key, serialized]);
}

export function useGraphHistory() {
  const [history, setHistory] = useState<{
    back: GraphLocation[];
    forward: GraphLocation[];
  }>({ back: [], forward: [] });
  return {
    canGoBack: history.back.length > 0,
    canGoForward: history.forward.length > 0,
    record(location: GraphLocation) {
      setHistory(({ back }) => ({
        back: [...back.slice(-49), location],
        forward: [],
      }));
    },
    go(direction: "back" | "forward", current: GraphLocation) {
      const target = history[direction].at(-1);
      if (!target) return;
      setHistory(
        direction === "back"
          ? {
              back: history.back.slice(0, -1),
              forward: [...history.forward, current],
            }
          : {
              back: [...history.back, current],
              forward: history.forward.slice(0, -1),
            },
      );
      return target;
    },
  };
}
