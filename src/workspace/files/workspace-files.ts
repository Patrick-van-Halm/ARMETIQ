import { useMemo, useSyncExternalStore } from "react";
import type { FileChange } from "./file-actions";
import type { FileLocation } from "./file-position";
import {
  fileStateReady,
  readFileStorage,
  subscribeFileState,
  writeFileStorage,
} from "./file-storage";

type Stop = {
  path: string;
  location?: FileLocation | undefined;
  visit?: number;
};
type View = {
  path: string | null;
  tabs: string[];
  recent: string[];
  alongside: boolean;
};
type State = View & { history: Stop[]; index: number; visit: number };

const empty: State = {
  path: null,
  tabs: [],
  recent: [],
  alongside: false,
  history: [],
  index: -1,
  visit: 0,
};

const key = (root: string) => `armetiq:workspace-files:${root}`;
const stores = new Map<string, State>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  const unlisten = subscribeFileState(listener);
  return () => {
    listeners.delete(listener);
    unlisten();
  };
}

function snapshot(root: string | undefined): State {
  if (!root) return empty;
  const cached = stores.get(root);
  if (cached) return cached;
  const view = readFileStorage<View>(key(root), empty);
  const state = {
    ...empty,
    ...view,
    history: view.path ? [{ path: view.path }] : [],
    index: view.path ? 0 : -1,
  };
  if (fileStateReady()) stores.set(root, state);
  return fileStateReady() ? state : empty;
}

function update(root: string | undefined, reduce: (state: State) => State) {
  if (!root) return;
  const state = snapshot(root);
  const next = reduce(state);
  if (state === next) return;
  stores.set(root, next);
  const { path, tabs, recent, alongside } = next;
  void writeFileStorage(key(root), { path, tabs, recent, alongside });
  for (const listener of listeners) listener();
}

function recent(paths: string[], path: string) {
  return [path, ...paths.filter((item) => item !== path)].slice(0, 30);
}

function sameLocation(a?: FileLocation, b?: FileLocation) {
  return a?.start === b?.start && a?.end === b?.end && a?.column === b?.column;
}

function openIn(state: State, path: string, location?: FileLocation): State {
  const last = state.history[state.index];
  const visit = state.visit + 1;
  const stop = { path, location, visit };
  const sameStop = last?.path === path && sameLocation(last.location, location);
  const history = sameStop
    ? state.history.map((item, index) => (index === state.index ? stop : item))
    : [...state.history.slice(0, state.index + 1), stop].slice(-100);
  return {
    ...state,
    path,
    visit,
    history,
    tabs: state.tabs.includes(path) ? state.tabs : [...state.tabs, path],
    recent: recent(state.recent, path),
    index: sameStop ? state.index : history.length - 1,
  };
}

function remapFiles(state: State, change: FileChange): State {
  const remap = (path: string) =>
    path === change.path || path.startsWith(`${change.path}/`)
      ? change.target === null
        ? null
        : `${change.target}${path.slice(change.path.length)}`
      : path;
  const tabs = state.tabs.map(remap).filter((path) => path !== null);
  const history = state.history.flatMap((stop) => {
    const path = remap(stop.path);
    return path === null ? [] : [{ ...stop, path }];
  });
  const index =
    state.history
      .slice(0, state.index + 1)
      .filter((stop) => remap(stop.path) !== null).length - 1;
  const path = (state.path && remap(state.path)) || tabs.at(-1) || null;
  return {
    ...state,
    path,
    tabs,
    history,
    index,
    recent: state.recent.map(remap).filter((path) => path !== null),
  };
}

export function useWorkspaceFiles(root: string | undefined) {
  const state = useSyncExternalStore(
    subscribe,
    () => snapshot(root),
    () => empty,
  );
  const actions = useMemo(
    () => ({
      open(path: string, location?: FileLocation) {
        update(root, (state) => openIn(state, path, location));
      },
      close(path?: string) {
        update(root, (state) => {
          const closing = path ?? state.path;
          if (!closing) return state;
          const tabs = state.tabs.filter((item) => item !== closing);
          const next =
            state.path !== closing
              ? state.path
              : (tabs[Math.max(0, state.tabs.indexOf(closing) - 1)] ?? null);
          return { ...state, tabs, path: next };
        });
      },
      step(direction: -1 | 1) {
        update(root, (state) => {
          const index = state.index + direction;
          const stop = state.history[index];
          if (!stop) return state;
          const { path } = stop;
          const visit = state.visit + 1;
          return {
            ...state,
            path,
            index,
            visit,
            tabs: state.tabs.includes(path)
              ? state.tabs
              : [...state.tabs, path],
            recent: recent(state.recent, path),
            history: state.history.map((item, i) =>
              i === index ? { ...stop, visit } : item,
            ),
          };
        });
      },
      setAlongside(alongside: boolean) {
        update(root, (state) => ({ ...state, alongside }));
      },
      change(change: FileChange) {
        update(root, (state) => remapFiles(state, change));
      },
    }),
    [root],
  );
  const stop = state.history[state.index];
  return {
    ...actions,
    path: state.path,
    tabs: state.tabs,
    recent: state.recent,
    alongside: state.alongside,
    canBack: state.index > 0,
    canForward: state.index < state.history.length - 1,
    target:
      stop?.path === state.path && stop.location
        ? { location: stop.location, visit: stop.visit ?? state.visit }
        : undefined,
  };
}
export type WorkspaceFiles = ReturnType<typeof useWorkspaceFiles>;
