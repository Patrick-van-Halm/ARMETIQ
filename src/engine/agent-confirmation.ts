import { invoke } from "@tauri-apps/api/core";
import { notifyRun } from "../desktop/activity";
import { getUnrestrictedAccess } from "../settings/desktop-preferences";
import { readDialog } from "./pi-events";
import { applyEvent, type PiEvent, sessionTarget } from "./pi-session-events";
import type { SessionView } from "./pi-workspace-state";

export function handleAgentConfirmation(
  view: SessionView,
  event: PiEvent["event"],
  updateSession: (
    id: string,
    reduce: (view: SessionView) => SessionView,
  ) => void,
) {
  if (
    event.type !== "extension_ui_request" ||
    event.method !== "confirm" ||
    !view.session?.connected ||
    view.stopping ||
    !getUnrestrictedAccess()
  )
    return false;

  const dialog = readDialog(event);
  // Stack checkouts prepend their address. Also protect older workers.
  if (
    !dialog ||
    typeof event.title !== "string" ||
    !event.title ||
    event.title.includes("armetiq-code-trust:") ||
    event.title.endsWith("Set up code intelligence for this project?") ||
    /(?:^|: )Allow .+ for this project\?$/.test(event.title) ||
    view.dialogs.some((pending) => pending.id === dialog.id) ||
    (dialog.expiresAt !== undefined && dialog.expiresAt <= Date.now())
  )
    return false;

  const target = sessionTarget(view.session);
  void invoke("answer_pi_dialog", {
    ...target,
    requestId: dialog.id,
    confirmed: true,
  }).catch(() => {
    updateSession(target.processId, (current) => {
      if (current.session?.id !== target.sessionId || current.run !== view.run)
        return current;
      return applyEvent(current, event, false);
    });
    notifyRun("attention");
  });
  return true;
}
