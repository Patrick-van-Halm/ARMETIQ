import { invoke } from "@tauri-apps/api/core";
import { useEffect, useSyncExternalStore } from "react";
import {
  fileStateReady,
  fileStorageEntries,
  subscribeFileState,
  writeFileStorage,
} from "./file-storage";

type Draft = { text: string; base: string };
type SaveError = { detail: string; conflict: boolean };
const prefix = "armetiq:file-draft:";
const keyFor = (root: string, path: string) => `${root}\0${path}`;
const drafts = new Map<string, Draft>();
const saves = new Set<string>();
const failures = new Map<string, SaveError>();
const unrecoverable = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;

function hydrateDrafts() {
  for (const [key, value] of fileStorageEntries()) {
    if (
      key.startsWith(prefix) &&
      value &&
      typeof value === "object" &&
      "text" in value &&
      "base" in value &&
      typeof value.text === "string" &&
      typeof value.base === "string"
    ) {
      const path = key.slice(prefix.length);
      if (!drafts.has(path))
        drafts.set(path, { text: value.text, base: value.base });
    }
  }
  changed();
}
if (fileStateReady()) hydrateDrafts();
else subscribeFileState(hydrateDrafts);

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function changed() {
  version++;
  for (const listener of listeners) listener();
}

const getVersion = () => version;

function setDraft(key: string, draft?: Draft) {
  if (draft) drafts.set(key, draft);
  else drafts.delete(key);
  changed();
  return writeFileStorage(prefix + key, draft).then((success) => {
    if (drafts.get(key) === draft) {
      if (success) unrecoverable.delete(key);
      else unrecoverable.add(key);
      changed();
    }
    return success;
  });
}

export function hasUnsavedFiles() {
  return drafts.size > 0;
}

export function dirtyFilePaths(root: string) {
  const beginning = `${root}\0`;
  return [...drafts.keys()]
    .filter((key) => key.startsWith(beginning))
    .map((key) => key.slice(beginning.length));
}

export function useDirtyFilePaths(root: string) {
  useSyncExternalStore(subscribe, getVersion, getVersion);
  return dirtyFilePaths(root);
}

export function pendingFilePaths(root: string) {
  const beginning = `${root}\0`;
  return [...saves]
    .filter((key) => key.startsWith(beginning))
    .map((key) => key.slice(beginning.length));
}

export function moveFileDrafts(root: string, from: string, to: string) {
  const source = keyFor(root, from);
  if (from === to || to.startsWith(`${from}/`)) return;
  for (const [key, draft] of drafts) {
    if (key !== source && !key.startsWith(`${source}/`)) continue;
    const dest = keyFor(root, to) + key.slice(source.length);
    drafts.delete(key);
    // Keep the old backup until the new location is durable.
    void setDraft(dest, draft).then((saved) => {
      if (saved && !drafts.has(key)) void setDraft(key);
    });
  }
}

export const toLf = (text: string) => text.replace(/\r\n/g, "\n");

async function saveDraft(root: string, path: string, disk?: string) {
  const key = keyFor(root, path);
  const draft = drafts.get(key);
  if (!draft || saves.has(key)) return;
  const base = disk ?? draft.base;
  const text = base.includes("\r\n")
    ? draft.text.replace(/\n/g, "\r\n")
    : draft.text;
  saves.add(key);
  failures.delete(key);
  changed();
  try {
    await invoke("write_workspace_file", {
      workspaceRoot: root,
      path,
      text,
      base,
    });
    const latest = drafts.get(key);
    void setDraft(
      key,
      latest && latest.text !== draft.text
        ? { base: text, text: latest.text }
        : undefined,
    );
    return text;
  } catch (error) {
    const detail = String(error);
    failures.set(key, { detail, conflict: detail.includes("changed on disk") });
    return;
  } finally {
    saves.delete(key);
    changed();
  }
}

export async function saveAllFileDrafts(root: string) {
  const paths = dirtyFilePaths(root);
  await Promise.all(paths.map((path) => saveDraft(root, path)));
  return paths.filter((path) => failures.has(keyFor(root, path)));
}

export function useFileDraft({
  workspaceRoot,
  path,
  disk,
  onSaved,
}: {
  workspaceRoot: string;
  path: string;
  disk: string | null | undefined;
  onSaved: (text: string) => void;
}) {
  useSyncExternalStore(subscribe, getVersion, getVersion);
  const key = keyFor(workspaceRoot, path);
  const draft = drafts.get(key);
  const error = failures.get(key);
  const saving = saves.has(key);
  useEffect(() => {
    // The disk write may have finished immediately before the previous app exited.
    if (
      !saving &&
      draft &&
      typeof disk === "string" &&
      draft.text === toLf(disk) &&
      drafts.get(key) === draft
    ) {
      failures.delete(key);
      void setDraft(key);
    }
  }, [draft, disk, key, saving]);

  return {
    text: draft?.text ?? (disk == null ? null : toLf(disk)),
    base: draft?.base,
    dirty: Boolean(draft),
    recoverable: !unrecoverable.has(key),
    saving,
    error,
    conflict: Boolean(
      draft &&
        (error?.conflict || (typeof disk === "string" && disk !== draft.base)),
    ),
    edit(text: string) {
      const current = drafts.get(key);
      const base = current?.base ?? disk;
      if (base == null) return;
      failures.delete(key);
      void setDraft(
        key,
        text === toLf(base) && !saves.has(key) ? undefined : { base, text },
      );
    },
    revert() {
      if (saves.has(key)) return;
      failures.delete(key);
      void setDraft(key);
    },
    async save(overwriteDisk?: string) {
      const text = await saveDraft(workspaceRoot, path, overwriteDisk);
      if (text !== undefined) onSaved(text);
    },
  };
}
