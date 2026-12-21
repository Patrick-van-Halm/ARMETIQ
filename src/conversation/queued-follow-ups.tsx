import { GripVertical, ImageIcon, Navigation, Pencil, X } from "lucide-react";
import {
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { Button } from "../components/ui/button";
import { HoverCard } from "../components/ui/hover-card";
import { Textarea } from "../components/ui/textarea";
import { IMAGE_ONLY_PROMPT } from "../engine/chat-image";
import { canCompose, type QueuedPrompt } from "../engine/pi-workspace-state";
import type { usePiWorkspace } from "../engine/use-pi-workspace";
import { hasComposerContent } from "./composer-policy";

type Pi = ReturnType<typeof usePiWorkspace>;

function screenshotLabel(count: number) {
  return count === 1 ? "Screenshot" : `${count} screenshots`;
}

function EditFollowUp({
  item,
  position,
  onDone,
}: {
  item: QueuedPrompt;
  position: number;
  onDone: (text: string | null) => void;
}) {
  const [text, setText] = useState(
    item.images.length && item.text === IMAGE_ONLY_PROMPT ? "" : item.text,
  );
  const input = useRef<HTMLTextAreaElement>(null);
  const empty = !hasComposerContent(text, item.images.length);
  const savedText = text.trim() ? text : IMAGE_ONLY_PROMPT;
  // The user just chose Edit, so move straight into the text.
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  return (
    <div className="flex w-full flex-col gap-1.5 py-1">
      <Textarea
        ref={input}
        aria-label={`Edit follow-up ${position}`}
        className="max-h-40 min-h-10 py-1.5"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onDone(null);
          } else if (
            event.key === "Enter" &&
            !event.shiftKey &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            if (!empty) onDone(savedText);
          }
        }}
      />
      <div className="flex justify-end gap-1">
        <HoverCard content="Cancel (Esc)" side="top">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-keyshortcuts="Escape"
            onClick={() => onDone(null)}
          >
            Cancel
          </Button>
        </HoverCard>
        <HoverCard content="Save (Enter)" side="top">
          <Button
            type="button"
            size="sm"
            aria-keyshortcuts="Enter"
            disabled={empty}
            onClick={() => onDone(savedText)}
          >
            Save
          </Button>
        </HoverCard>
      </div>
    </div>
  );
}

export function QueuedFollowUps({
  pi,
  supportsImages,
}: {
  pi: Pi;
  supportsImages: boolean;
}) {
  const { state } = pi;
  const list = useRef<HTMLOListElement>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const isRunning = state.run !== null;
  const loop = state.run?.loop;
  const canMessage = canCompose(state);
  // A steer in flight already shows at the end of the transcript.
  const items = state.queue.flatMap((item, index) =>
    item.id === state.steeringId ? [] : [{ item, index }],
  );
  const nextNeedsImageModel =
    !supportsImages && Boolean(state.queue[0]?.images.length);
  if (!items.length) return null;

  function move(id: string, to: number) {
    pi.moveQueued(id, to);
    // Reordering can detach the focused button, so put focus back on it.
    requestAnimationFrame(() =>
      list.current
        ?.querySelector<HTMLElement>(`[data-grip="${id}"]`)
        ?.focus({ preventScroll: false }),
    );
  }

  function moveByKey(event: KeyboardEvent, id: string, index: number) {
    const step =
      event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
    if (!step) return;
    event.preventDefault();
    move(id, index + step);
  }

  function dragTo(event: PointerEvent, id: string, index: number) {
    const node = list.current;
    if (dragging !== id || !node) return;
    const { clientY } = event;
    const bounds = node.getBoundingClientRect();
    if (clientY < bounds.top + 16) node.scrollTop -= 8;
    else if (clientY > bounds.bottom - 16) node.scrollTop += 8;
    let target = index;
    for (const row of node.querySelectorAll<HTMLElement>("[data-index]")) {
      const at = Number(row.dataset.index);
      const { top, height } = row.getBoundingClientRect();
      const middle = top + height / 2;
      if (at < index && clientY < middle) target = Math.min(target, at);
      if (at > index && clientY > middle) target = Math.max(target, at);
    }
    if (target !== index) pi.moveQueued(id, target);
  }

  return (
    <section aria-label="Queued follow-ups" className="mb-2">
      <div className="flex min-h-8 items-center justify-between gap-2">
        <h2 className="text-sm font-medium">
          Queued follow-ups{" "}
          <span className="text-muted-foreground tabular-nums">
            ({items.length})
          </span>
        </h2>
        {!isRunning && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={
              !canMessage ||
              Boolean(state.steeringId) ||
              nextNeedsImageModel ||
              state.queueEdit?.id === state.queue[0]?.id
            }
            onClick={() => pi.sendPrompt("queue")}
          >
            Send next
          </Button>
        )}
      </div>
      {!isRunning && nextNeedsImageModel && (
        <p role="status" className="mb-1 text-xs text-muted-foreground">
          Choose a model that supports images to send the next follow-up.
        </p>
      )}
      <ol
        ref={list}
        className="max-h-44 divide-y divide-border overflow-y-auto rounded-lg border border-border bg-card"
      >
        {items.map(({ item, index }, position) => {
          const { id, text, images } = item;
          const label = `follow-up ${position + 1}`;
          const image = images.length > 0;
          const editing = state.queueEdit?.id === id;
          const canSteer =
            canMessage &&
            state.agentStarted &&
            !state.stopping &&
            !state.steeringId &&
            !state.recall &&
            !state.sendNow &&
            !editing &&
            !(image && !supportsImages);
          return (
            <li
              key={id}
              data-index={index}
              className={`flex items-start gap-1 px-1 py-1 transition-colors ${dragging === id ? "bg-accent" : ""}`}
            >
              <HoverCard content="Drag to reorder (↑/↓ on focus)" side="top">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  data-grip={id}
                  className={`shrink-0 touch-none text-muted-foreground ${dragging === id ? "cursor-grabbing" : "cursor-grab"}`}
                  aria-label={`Reorder ${label}`}
                  aria-keyshortcuts="ArrowUp ArrowDown"
                  disabled={items.length < 2}
                  onKeyDown={(event) => moveByKey(event, id, index)}
                  onPointerDown={(event) => {
                    if (event.button !== 0) return;
                    event.currentTarget.setPointerCapture(event.pointerId);
                    setDragging(id);
                  }}
                  onPointerMove={(event) => dragTo(event, id, index)}
                  onPointerUp={() => setDragging(null)}
                  onPointerCancel={() => setDragging(null)}
                  onLostPointerCapture={() => setDragging(null)}
                >
                  <GripVertical aria-hidden="true" />
                </Button>
              </HoverCard>
              {editing ? (
                <EditFollowUp
                  item={item}
                  position={position + 1}
                  onDone={(edited) => {
                    pi.finishQueueEdit(edited);
                    requestAnimationFrame(() =>
                      list.current
                        ?.querySelector<HTMLElement>(`[data-edit="${id}"]`)
                        ?.focus(),
                    );
                  }}
                />
              ) : (
                <>
                  <div className="min-w-0 flex-1 py-1">
                    {(!image || text !== IMAGE_ONLY_PROMPT) && (
                      <HoverCard content={text} side="top">
                        <p className="line-clamp-2 text-sm wrap-anywhere">
                          {text}
                        </p>
                      </HoverCard>
                    )}
                    {image && (
                      <span className="mt-0.5 inline-flex items-center gap-1 text-xs text-muted-foreground">
                        <ImageIcon className="size-3.5" aria-hidden="true" />
                        {screenshotLabel(images.length)}
                      </span>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-0.5">
                    {isRunning && !loop && (
                      <HoverCard
                        content={
                          image && !supportsImages
                            ? "This model can’t steer with a screenshot"
                            : "Redirect the run at its next step"
                        }
                        side="top"
                      >
                        <span className="inline-flex">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            aria-label={`Steer with ${label}`}
                            disabled={!canSteer}
                            onClick={() => void pi.steerPrompt(id)}
                          >
                            <Navigation aria-hidden="true" />
                            Steer
                          </Button>
                        </span>
                      </HoverCard>
                    )}
                    <HoverCard content="Edit" side="top">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        data-edit={id}
                        aria-label={`Edit ${label}`}
                        disabled={Boolean(state.queueEdit)}
                        onClick={() => pi.startQueueEdit(id)}
                      >
                        <Pencil aria-hidden="true" />
                      </Button>
                    </HoverCard>
                    <HoverCard content="Remove" side="top" align="end">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        className="hover:text-destructive"
                        aria-label={`Remove ${label}`}
                        onClick={() => pi.removeQueued(id)}
                      >
                        <X aria-hidden="true" />
                      </Button>
                    </HoverCard>
                  </div>
                </>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
