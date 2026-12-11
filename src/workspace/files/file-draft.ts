import { invoke } from "@tauri-apps/api/core";
import { useReducer, useState } from "react";

/** Edited text (with `\n` line endings) and the disk text it started from. */
type Draft = { text: string; base: string };

// Module scope keeps unsaved edits when the viewer closes or switches files.
const drafts = new Map<string, Draft>();
const saves = new Map<string, { key: string }>();

export function moveFileDrafts(
  workspaceRoot: string,
  from: string,
  to: string,
) {
  const prefix = `${workspaceRoot}\0${from}`;
  for (const key of new Set([...drafts.keys(), ...saves.keys()])) {
    if (key !== prefix && !key.startsWith(`${prefix}/`)) continue;
    const target = `${workspaceRoot}\0${to}${key.slice(prefix.length)}`;
    const draft = drafts.get(key);
    if (draft) {
      drafts.delete(key);
      drafts.set(target, draft);
    }
    const save = saves.get(key);
    if (save) {
      saves.delete(key);
      save.key = target;
      saves.set(target, save);
    }
  }
}

/** Text from `CHANGED_ON_DISK` in `src-tauri/src/file_explorer/mutations.rs`. */
const CHANGED_ON_DISK = "changed on disk";

const toLf = (text: string) => text.replace(/\r\n/g, "\n");

type SaveError = { key: string; detail: string; conflict: boolean };

/**
 * Editable copy of the file at `path`. `disk` is the text last read from disk,
 * or null/undefined while loading or for binary files.
 */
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
  const key = `${workspaceRoot}\0${path}`;
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const [failure, setFailure] = useState<SaveError>();
  const draft = drafts.get(key);
  const error = failure?.key === key ? failure : undefined;

  const edit = (text: string) => {
    if (disk == null) return;
    const base = draft?.base ?? disk;
    // The old disk text can become an unsaved edit once the write completes.
    if (!saves.has(key) && text === toLf(base)) drafts.delete(key);
    else drafts.set(key, { text, base });
    rerender();
  };

  const revert = () => {
    drafts.delete(key);
    setFailure(undefined);
    rerender();
  };

  /** Saves the draft; `force` overwrites a file that changed on disk. */
  const save = async (force = false) => {
    if (!draft || saves.has(key)) return;
    // Keep the file's Windows line endings; the editor works with `\n`.
    const text = draft.base.includes("\r\n")
      ? draft.text.replace(/\n/g, "\r\n")
      : draft.text;
    const saving = { key };
    saves.set(key, saving);
    rerender();
    setFailure(undefined);
    try {
      await invoke("write_workspace_file", {
        workspaceRoot,
        path,
        text,
        base: force ? null : draft.base,
      });
      const latest = drafts.get(saving.key);
      // Compare newer edits against what was actually written.
      if (latest?.text === toLf(text)) drafts.delete(saving.key);
      else if (latest) drafts.set(saving.key, { ...latest, base: text });
      onSaved(text);
    } catch (reason) {
      const detail = String(reason);
      setFailure({
        key: saving.key,
        detail,
        conflict: detail.includes(CHANGED_ON_DISK),
      });
    } finally {
      saves.delete(saving.key);
      rerender();
    }
  };

  return {
    /** The text to show, or null when the file isn't text. */
    text: draft?.text ?? (disk == null ? null : toLf(disk)),
    dirty: Boolean(draft),
    /** The file on disk changed after editing started. */
    conflict: Boolean(
      (draft && disk != null && draft.base !== disk) || error?.conflict,
    ),
    saving: saves.has(key),
    error,
    edit,
    revert,
    save,
  };
}
