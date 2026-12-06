import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { displayPath, folderName, remoteFolder } from "../display-path";

export type MentionCheckout = { root: string; mainRoot: string };

export type MentionSession = {
  id: string;
  title: string;
  root: string;
  mainRoot: string;
  lastUserMessageAt: number | null;
};

type Loaded = { key: string; sessions: MentionSession[]; error?: string };

/**
 * Saved sessions across known workspaces, most recent user message first.
 * Reloads when the checkouts or `reload` change; `null` when mentions are unavailable.
 */
export function useMentionSessions(
  checkouts: MentionCheckout[] | null,
  reload: unknown,
) {
  const key = checkouts ? JSON.stringify(checkouts) : null;
  const [loaded, setLoaded] = useState<Loaded>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `reload` only triggers a fresh list.
  useEffect(() => {
    if (!key) return;
    let current = true;
    // Callers build a fresh array each render, so the serialized `key` is what's sent.
    const checkouts: unknown = JSON.parse(key);
    void invoke<MentionSession[]>("list_mention_sessions", { checkouts }).then(
      (sessions) => {
        if (current) setLoaded({ key, sessions });
      },
      () => {
        if (current)
          setLoaded({ key, sessions: [], error: "Could not load sessions." });
      },
    );
    return () => {
      current = false;
    };
  }, [key, reload]);
  if (!key) return null;
  // Keep the previous list while a reload runs so chips don't flicker.
  return loaded;
}

/** The workspace pill shown with a session: folder name, marked WSL or SSH when remote. */
export function workspacePill({ root, mainRoot }: MentionSession) {
  const remote = remoteFolder(mainRoot);
  const name = folderName(displayPath(mainRoot));
  return {
    label: remote ? `${name} · ${remote.kind.toUpperCase()}` : name,
    title: `Workspace: ${displayPath(root)}`,
  };
}
