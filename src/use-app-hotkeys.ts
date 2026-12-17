import { useEffect, useEffectEvent } from "react";
import { isDialogOpen } from "@/lib/modal";

import { dispatchConversationAction } from "./conversation/chat-actions";
import { requestConversationHistoryAction } from "./workspace/history/history-events";

export type DesktopPage =
  | "commands"
  | "shortcuts"
  | "preferences"
  | "activity"
  | "recovery";
export type Command = {
  label: string;
  shortcut?: string;
  run: () => void;
  disabled?: boolean;
};

function chord(event: KeyboardEvent) {
  const keys = [];
  if (event.ctrlKey || event.metaKey) keys.push("Ctrl");
  if (event.altKey) keys.push("Alt");
  if (event.shiftKey) keys.push("Shift");
  keys.push(event.code === "Backquote" ? "`" : event.key.replace("Arrow", ""));
  return keys.join("+").toLowerCase();
}
export function useAppHotkeys({
  setPage,
  quickOpen,
  showChat,
  hasSession,
  blocked,
  canSwitch,
  hasWorkspace,
  toggleBrowser,
  toggleApiMap,
  toggleFiles,
  toggleFileExpand,
  toggleConsole,
  toggleSettings,
  toggleFolderMenu,
  toggleTodos,
  newSession,
}: {
  setPage: (page: DesktopPage) => void;
  quickOpen: () => void;
  showChat: () => void;
  hasSession: boolean;
  blocked: boolean;
  canSwitch: boolean;
  hasWorkspace: boolean;
  toggleBrowser: () => void;
  toggleApiMap: () => void;
  toggleFiles: () => void;
  /** Missing while no file is open. */
  toggleFileExpand: (() => void) | undefined;
  toggleConsole: (() => void) | undefined;
  toggleSettings: () => void;
  toggleFolderMenu: () => void;
  toggleTodos: () => void;
  newSession: () => void;
}) {
  const chat =
    (action: Parameters<typeof dispatchConversationAction>[0]) => () => {
      showChat();
      requestAnimationFrame(() => dispatchConversationAction(action));
    };
  const history =
    (action: Parameters<typeof requestConversationHistoryAction>[0]) => () =>
      requestConversationHistoryAction(action);
  const commands: Command[] = [
    {
      label: "New session",
      shortcut: "Ctrl+N",
      run: newSession,
      disabled: !canSwitch,
    },
    {
      label: "Open folder",
      shortcut: "Ctrl+O",
      run: toggleFolderMenu,
      disabled: !canSwitch,
    },
    {
      label: "Find conversation",
      shortcut: "Ctrl+Shift+F",
      run: history("search"),
      disabled: !canSwitch,
    },
    {
      label: "Recently visited conversations",
      run: history("recent"),
      disabled: !canSwitch,
    },
    {
      label: "Previous conversation",
      shortcut: "Alt+Left",
      run: history("back"),
      disabled: !canSwitch,
    },
    {
      label: "Next conversation",
      shortcut: "Alt+Right",
      run: history("forward"),
      disabled: !canSwitch,
    },
    {
      label: "Reopen closed conversation",
      shortcut: "Ctrl+Shift+T",
      run: history("reopen"),
      disabled: !canSwitch,
    },
    {
      label: "Find in conversation",
      shortcut: "Ctrl+F",
      run: chat("find"),
      disabled: !hasSession,
    },
    {
      label: "Focus composer",
      shortcut: "Alt+Enter",
      run: chat("focus-composer"),
      disabled: !hasSession,
    },
    {
      label: "Jump to latest",
      shortcut: "Ctrl+End",
      run: chat("jump-latest"),
      disabled: !hasSession,
    },
    {
      label: "Previous prompt",
      shortcut: "Alt+Up",
      run: chat("previous-message"),
      disabled: !hasSession,
    },
    {
      label: "Next prompt",
      shortcut: "Alt+Down",
      run: chat("next-message"),
      disabled: !hasSession,
    },
    {
      label: "Show prompts in conversation",
      run: chat("show-prompts"),
      disabled: !hasSession,
    },
    {
      label: "Show bookmarked messages",
      run: chat("show-bookmarks"),
      disabled: !hasSession,
    },
    {
      label: "Collapse tool activity",
      run: chat("collapse-tools"),
      disabled: !hasSession,
    },
    {
      label: "Show or hide message timestamps",
      run: chat("toggle-timestamps"),
      disabled: !hasSession,
    },
    {
      label: "Quick open file",
      shortcut: "Ctrl+P",
      run: quickOpen,
      disabled: !hasWorkspace,
    },
    {
      label: "Files",
      shortcut: "Ctrl+E",
      run: toggleFiles,
      disabled: !hasWorkspace,
    },
    {
      label: "Expand file preview over the chat",
      shortcut: "Ctrl+Shift+E",
      run: () => toggleFileExpand?.(),
      disabled: !toggleFileExpand,
    },
    {
      label: "Code Graph",
      shortcut: "Ctrl+G",
      run: toggleApiMap,
      disabled: !hasWorkspace,
    },
    { label: "Browser", shortcut: "Ctrl+B", run: toggleBrowser },
    {
      label: "Terminal",
      shortcut: "Ctrl+`",
      run: () => toggleConsole?.(),
      disabled: !toggleConsole,
    },
    { label: "Todos", shortcut: "Ctrl+T", run: toggleTodos },
    { label: "Settings", shortcut: "Ctrl+,", run: toggleSettings },
    {
      label: "Startup, notifications and text size",
      run: () => setPage("preferences"),
    },
    {
      label: "Notification history",
      shortcut: "Ctrl+Shift+N",
      run: () => setPage("activity"),
    },
    {
      label: "Recover drafts and interrupted work",
      run: () => setPage("recovery"),
    },
    {
      label: "Keyboard shortcuts",
      shortcut: "Ctrl+/",
      run: () => setPage("shortcuts"),
    },
    { label: "Commands", shortcut: "Ctrl+K", run: () => setPage("commands") },
  ];
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      blocked ||
      isDialogOpen() ||
      !(event.ctrlKey || event.metaKey || event.altKey)
    )
      return;
    const key = chord(event);
    if (
      event.target instanceof Element &&
      event.target.closest("input,textarea,select,[contenteditable=true]") &&
      ((key.startsWith("alt+") && key !== "alt+enter") || key === "ctrl+end")
    )
      return;
    const command = commands.find(
      (item) => item.shortcut?.toLowerCase() === key,
    );
    if (!command || command.disabled) return;
    event.preventDefault();
    if (!event.repeat) command.run();
  });
  useEffect(() => {
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return commands;
}
