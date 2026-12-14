import { invoke } from "@tauri-apps/api/core";
import { folderName } from "../display-path";
import type { Workspace } from "../engine/pi-events";
import type { SessionView } from "../engine/pi-workspace-state";
import { desktopPreferences } from "../settings/desktop-preferences";

export const preference = (key: string) =>
  desktopPreferences.read("desktop:" + key);
export function savePreference(key: string, value: string) {
  desktopPreferences.write("desktop:" + key, value);
}

export type Destination = {
  root: string;
  mainRoot: string;
  stackName: string | null;
  sessionId: string;
};
type RecoveryEntry = {
  destination: Destination;
  running: boolean;
  draft: boolean;
  queued: number;
};
export function recoveryEntries(): RecoveryEntry[] {
  try {
    const data: unknown = JSON.parse(preference("recovery") ?? "[]");
    return Array.isArray(data)
      ? data.filter(
          (item) =>
            typeof item?.destination?.sessionId === "string" &&
            typeof item.destination.root === "string" &&
            typeof item.destination.mainRoot === "string",
        )
      : [];
  } catch {
    return [];
  }
}
export function clearRecovery(sessionId: string) {
  const entries = recoveryEntries();
  const next = entries.filter(
    (item) => item.destination.sessionId !== sessionId,
  );
  if (next.length !== entries.length)
    savePreference("recovery", JSON.stringify(next));
}
export function trackRecovery(
  workspace: Workspace,
  before: SessionView,
  after: SessionView,
) {
  const session = after.session;
  if (!session || session.setup || session.temporary) return;
  const running = Boolean(after.run);
  const draft = Boolean(after.draft || after.draftImages.length);
  const queued = after.queue.length + after.recoveredQueue.length;
  if (
    session.id === before.session?.id &&
    running === Boolean(before.run) &&
    draft === Boolean(before.draft || before.draftImages.length) &&
    queued === before.queue.length + before.recoveredQueue.length
  )
    return;
  if (!running && !draft && !queued) {
    if (before.session?.id === session.id) clearRecovery(session.id);
    return;
  }
  const destination = {
    root: workspace.root,
    mainRoot: workspace.mainRoot,
    stackName: workspace.stackName ?? null,
    sessionId: session.id,
  };
  savePreference(
    "recovery",
    JSON.stringify([
      { destination, running, draft, queued },
      ...recoveryEntries().filter(
        (item) => item.destination.sessionId !== session.id,
      ),
    ]),
  );
}
export type Activity = {
  id: string;
  time: number;
  message: string;
  destination?: Destination | undefined;
};
const historyKey = "activity";
// Free-form toast messages can contain private text. Only saved run events
// have a destination and may be written to desktop preferences.
const transient: Activity[] = [];
export function clearActivities() {
  transient.length = 0;
  savePreference(historyKey, "[]");
}
export function activities(): Activity[] {
  return [...transient, ...savedActivities()]
    .sort((a, b) => b.time - a.time)
    .slice(0, 100);
}
function savedActivities(): Activity[] {
  try {
    const data: unknown = JSON.parse(preference(historyKey) ?? "[]");
    if (Array.isArray(data))
      return data.filter(
        (item) =>
          typeof item?.message === "string" &&
          typeof item.id === "string" &&
          typeof item.time === "number" &&
          item.destination &&
          typeof item.destination.root === "string" &&
          typeof item.destination.mainRoot === "string" &&
          typeof item.destination.sessionId === "string" &&
          (item.destination.stackName === null ||
            typeof item.destination.stackName === "string"),
      );
  } catch {
    return [];
  }
  return [];
}

export function recordActivity(message: string, destination?: Destination) {
  const id = crypto.randomUUID();
  const recent = activities();
  const time = Date.now();
  if (
    !destination &&
    recent[0]?.message === message &&
    time - recent[0].time < 2000
  )
    return recent[0].id;
  if (destination) {
    savePreference(
      historyKey,
      JSON.stringify([
        { id, time, message, destination },
        ...savedActivities().slice(0, 99),
      ]),
    );
  } else {
    transient.unshift({ id, time, message });
    transient.splice(100);
  }
  return id;
}

function quiet() {
  const start = preference("quiet-start");
  const end = preference("quiet-end");
  if (!start || !end || start === end) return false;
  const now = new Date().toTimeString().slice(0, 5);
  return start < end ? now >= start && now < end : now >= start || now < end;
}

export function notifyRun(
  kind: "attention" | "finished" | "failure",
  workspace?: Workspace | null,
  session?: SessionView["session"],
  title?: string,
) {
  const destination =
    workspace && session && !session.temporary && !session.setup
      ? {
          root: workspace.root,
          mainRoot: workspace.mainRoot,
          stackName: workspace.stackName ?? null,
          sessionId: session.id,
        }
      : undefined;
  const context =
    destination && preference("names") === "true"
      ? [destination.stackName ?? folderName(destination.mainRoot), title]
          .filter(Boolean)
          .join(" · ")
      : undefined;
  const message = {
    attention: "Input needed",
    finished: "Run finished",
    failure: "Run failed",
  }[kind];
  const notificationId = recordActivity(
    context ? message + " · " + context : message,
    destination,
  );
  if (preference(kind) === "false" || quiet()) return;
  void invoke("notify_run", { kind, context, notificationId }).catch(
    (error: unknown) => {
      console.error("Could not send Windows notification", error);
    },
  );
}
