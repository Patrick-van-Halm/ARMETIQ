import { invoke } from "@tauri-apps/api/core";
import { compactionMarker, errorText, record } from "./pi-events";
import { canCompose, type Model, type SessionView } from "./pi-workspace-state";

export async function summarizeSession(
  state: Model,
  updateSession: (
    processId: string,
    reduce: (view: SessionView) => SessionView,
  ) => void,
  afterCompact: SessionView["afterCompact"] = null,
) {
  const { session } = state;
  if (
    !session ||
    !canCompose(state) ||
    state.run ||
    state.steeringId ||
    !state.items.length
  )
    return;
  updateSession(session.processId, (s) => ({
    ...s,
    compacting: true,
    afterCompact,
    error: null,
    autoCompaction: null,
  }));
  try {
    await invoke("compact_session", {
      sessionId: session.id,
      processId: session.processId,
    });
    // The terminal RPC response releases the composer.
  } catch (error) {
    updateSession(session.processId, (s) => ({
      ...s,
      compacting: false,
      afterCompact: null,
      error: errorText(error, "Could not compact this chat. Try again."),
    }));
  }
}

export function readTokenCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

export function applyCompactionEvent(
  state: SessionView,
  event: Record<string, unknown>,
): SessionView | undefined {
  if (!state.session?.connected) return undefined;
  const automatic = event.reason === "threshold" || event.reason === "overflow";
  if (event.type === "compaction_start" && automatic)
    return { ...state, autoCompaction: "running" };
  if (event.type === "compaction_end") {
    const result = event.aborted === true ? undefined : record(event.result);
    const status =
      event.aborted === true ? "cancelled" : result ? "finished" : "failed";
    return {
      ...state,
      items: result
        ? [...state.items, compactionMarker(result.tokensBefore)]
        : state.items,
      contextTokens: result
        ? readTokenCount(result.estimatedTokensAfter)
        : state.contextTokens,
      autoCompaction: automatic ? status : state.autoCompaction,
    };
  }
  if (event.type === "response" && event.command === "compact") {
    if (event.success !== true) {
      return {
        ...state,
        compacting: false,
        afterCompact: null,
        error: `Could not compact: ${errorText(event.error, "Pi could not compact this chat.")}`,
      };
    }
    const data = record(event.data);
    return {
      ...state,
      compacting: false,
      // compaction_end normally adds the marker; add one if it was missed.
      items:
        state.items.at(-1)?.kind === "compaction"
          ? state.items
          : [...state.items, compactionMarker(data?.tokensBefore)],
      contextTokens: readTokenCount(data?.estimatedTokensAfter),
      autoCompaction: "finished",
    };
  }
  return undefined;
}
