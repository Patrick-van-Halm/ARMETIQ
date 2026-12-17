import { displayPath, remoteFolder } from "@/display-path";
import { desktopPreferences } from "@/settings/desktop-preferences";
import type { ConsoleTask } from "./console-task";

export const MAX_TABS = 16;
export type TerminalStatus =
  | "idle"
  | "starting"
  | "running"
  | "finished"
  | "failed";

type TabLayout = {
  cwd: string;
  profile: string;
  number: number;
  name?: string;
  task?: ConsoleTask;
};

export type ConsoleTab = TabLayout & {
  id: string;
  session?: string | undefined;
  status: TerminalStatus;
  unread?: boolean;
};

function isTask(value: unknown): value is ConsoleTask {
  return (
    value !== null &&
    typeof value === "object" &&
    "name" in value &&
    typeof value.name === "string" &&
    "kind" in value &&
    (value.kind === "script" ||
      (value.kind === "command" &&
        "executable" in value &&
        typeof value.executable === "string" &&
        "args" in value &&
        Array.isArray(value.args) &&
        value.args.every((arg: unknown) => typeof arg === "string")))
  );
}

function isLayout(value: unknown): value is TabLayout {
  return (
    value !== null &&
    typeof value === "object" &&
    "cwd" in value &&
    typeof value.cwd === "string" &&
    Boolean(value.cwd) &&
    "profile" in value &&
    typeof value.profile === "string" &&
    "number" in value &&
    typeof value.number === "number" &&
    Number.isSafeInteger(value.number) &&
    (!("name" in value) || typeof value.name === "string") &&
    (!("task" in value) || isTask(value.task))
  );
}

function layoutKey(root: string) {
  return `armetiq.console-layout:${root}`;
}

export function readConsoleLayout(
  root: string,
): { tabs: ConsoleTab[]; selected: number } | undefined {
  try {
    const layout: unknown = JSON.parse(
      desktopPreferences.read(layoutKey(root)) ?? "null",
    );
    if (
      !layout ||
      typeof layout !== "object" ||
      !("tabs" in layout) ||
      !Array.isArray(layout.tabs)
    )
      return;
    return {
      tabs: layout.tabs
        .slice(0, MAX_TABS)
        .filter((tab) => isLayout(tab) && !tab.task)
        .map((tab) => ({
          ...tab,
          id: crypto.randomUUID(),
          session: undefined,
          status: "idle",
          unread: false,
        })),
      selected:
        "selected" in layout && typeof layout.selected === "number"
          ? layout.selected
          : 0,
    };
  } catch {
    return undefined;
  }
}

export function writeConsoleLayout(
  root: string,
  tabs: ConsoleTab[],
  selected: string,
) {
  const key = layoutKey(root);
  // Task tabs ran a one-off script; restore only shell tabs.
  const shells = tabs.filter((tab) => !tab.task);
  const value = JSON.stringify({
    selected: shells.findIndex((tab) => tab.id === selected),
    tabs: shells.map(({ cwd, profile, number, name }) => ({
      cwd,
      profile,
      number,
      name,
    })),
  });
  if (desktopPreferences.read(key) !== value)
    desktopPreferences.write(key, value);
}

export function isLive(status: TerminalStatus) {
  return status === "starting" || status === "running";
}

export function terminalDirectory(cwd: string, profile: string) {
  const remote = remoteFolder(cwd);
  const machine = remote
    ? `${remote.kind.toUpperCase()} · ${remote.connection}`
    : profile.startsWith("wsl:")
      ? `WSL · ${profile.slice(4)}`
      : "This computer";
  return `${machine} · ${remote?.path ?? displayPath(cwd)}`;
}
