import { errorText, record } from "./pi-events";
import type { QueuedPrompt, SessionView } from "./pi-workspace-state";

/** The individual messages behind a steer; combined steers keep them for display. */
export function steerParts(item: QueuedPrompt): QueuedPrompt[] {
  return item.parts ?? [item];
}

/** Steers sent together reach the model as one message, but still show separately until delivered. */
export function combineSteers(items: QueuedPrompt[], id: string): QueuedPrompt {
  const parts = items.flatMap(steerParts);
  const [only] = parts;
  if (parts.length === 1 && only) return { ...only, id };
  return {
    id,
    text: parts.map((item) => item.text.trim()).join("\n\n"),
    images: parts.flatMap((item) => item.images),
    parts,
  };
}

/** Applies Pi's reply to a recall. Undelivered steers merge into the next steer or rejoin the queue. */
export function applyRecall(
  state: SessionView,
  event: Record<string, unknown>,
): SessionView | null {
  const { recall } = state;
  if (
    event.type !== "response" ||
    event.command !== "clear_queue" ||
    !recall ||
    event.id !== recall.id
  )
    return null;
  const steering = record(event.data)?.steering;
  // Pi delivers steers in order, so the ones it returns are the newest.
  const count =
    event.success === true && Array.isArray(steering)
      ? Math.min(steering.length, state.steered.length)
      : 0;
  const kept = state.steered.length - count;
  const undelivered = state.steered.slice(kept);
  const next = {
    ...state,
    recall: null,
    steered: state.steered.slice(0, kept),
  };
  if (recall.edit === undefined) {
    const index = state.queue.findIndex(({ id }) => id === state.steeringId);
    const item = state.queue[index];
    if (!item) return { ...next, queue: [...undelivered, ...state.queue] };
    const queue = state.queue.slice();
    queue[index] = combineSteers([...undelivered, item], item.id);
    return { ...next, queue };
  }
  // Only the edited message leaves the steer; the others go back to Pi together.
  const parts = undelivered.flatMap(steerParts);
  const target = parts.find(({ id }) => id === recall.edit);
  const rest = parts.filter((item) => item !== target);
  const resend = rest[0] ? combineSteers(rest, rest[0].id) : null;
  const found = Boolean(target);
  return {
    ...next,
    queue: [
      ...(target ? [target] : []),
      ...(resend ? [resend] : []),
      ...state.queue,
    ],
    steeringId: resend?.id ?? state.steeringId,
    queueEdit:
      target && !state.queueEdit
        ? { id: recall.edit, held: false }
        : state.queueEdit,
    error:
      event.success !== true
        ? `Could not edit the steer: ${errorText(event.error, "It’s still queued.")}`
        : found
          ? null
          : "That steer already reached the agent, so it can’t be edited.",
  };
}
