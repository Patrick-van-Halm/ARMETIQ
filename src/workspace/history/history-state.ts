import { invoke } from "@tauri-apps/api/core";
import { desktopPreferences } from "../../settings/desktop-preferences";

export const historyLimit = 50;
const pinsKey = "armetiq:pinned-conversations";
const visitedKey = "armetiq:visited-conversations";

export type ConversationTarget = {
  id: string;
  root: string;
  mainRoot: string;
  stackName: string | null;
};

export type ConversationKey =
  | { id: string; checkoutKey: string }
  | { id: string; checkout: string };

export type ConversationResult = {
  id: string;
  checkoutKey: string;
  title: string;
  root: string | null;
  mainRoot: string | null;
  stackName: string | null;
  archived: boolean;
  available: boolean;
  changedAt: number;
  excerpt: string | null;
};

export function conversationTarget(
  result: ConversationResult,
): ConversationTarget | null {
  const { id, root, mainRoot, stackName, available } = result;
  return available && root && mainRoot
    ? { id, root, mainRoot, stackName }
    : null;
}

function readIds(key: string) {
  try {
    const value: unknown = JSON.parse(desktopPreferences.read(key) ?? "[]");
    return Array.isArray(value)
      ? value.filter((id): id is string => typeof id === "string")
      : [];
  } catch {
    return [];
  }
}

export function pinnedConversations() {
  return readIds(pinsKey);
}

export function toggleConversationPin(id: string) {
  const pins = pinnedConversations();
  const next = pins.includes(id)
    ? pins.filter((pin) => pin !== id)
    : [id, ...pins];
  desktopPreferences.write(pinsKey, JSON.stringify(next));
  return next;
}

export function visitedConversations() {
  return readIds(visitedKey);
}

export function markVisited(id: string) {
  const ids = visitedConversations();
  if (ids[0] !== id)
    desktopPreferences.write(
      visitedKey,
      JSON.stringify(
        [id, ...ids.filter((item) => item !== id)].slice(0, historyLimit),
      ),
    );
}

export function readConversation(key: ConversationKey) {
  return invoke<string>("read_conversation_markdown", { key });
}

export function renameConversation(key: ConversationKey, name: string) {
  return invoke<void>("rename_conversation", { key, name });
}

export function exportConversations(keys: ConversationKey[]) {
  return invoke<boolean>("export_conversations", { keys });
}
