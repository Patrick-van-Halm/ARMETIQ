import {
  Clock,
  LoaderCircle,
  Navigation,
  Pencil,
  SendHorizontal,
} from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "../components/ui/button";
import { HoverCard } from "../components/ui/hover-card";
import {
  type ChatImage,
  IMAGE_ONLY_PROMPT,
  imageSource,
} from "../engine/chat-image";
import type { ChatMessage } from "../engine/pi-events";
import type { SessionView } from "../engine/pi-workspace-state";
import { steerParts } from "../engine/steer-recall";
import { ViewImageButton } from "./image-viewer";
import { Markdown } from "./lazy-markdown";
import type { MentionContext } from "./mention-editor";
import { copyMentions } from "./mention-text";
import { MessageMeta } from "./message-meta";
import { WorkerReportMessage } from "./worker-report-message";
import { parseWorkerReportText } from "./worker-report-text";

function Bubble({
  text,
  images,
  mentions,
  pending,
  viewKey,
}: {
  text: string;
  images: ChatImage[] | undefined;
  mentions: MentionContext;
  pending?: boolean;
  /** Sent messages open their images in the transcript viewer. */
  viewKey?: (index: number) => string;
}) {
  const shownText = images?.length && text === IMAGE_ONLY_PROMPT ? "" : text;
  return (
    <div
      className={`w-fit max-w-[85%] space-y-2 ${pending ? "min-w-0" : "ml-auto"} rounded-lg border bg-card px-3.5 py-2.5 ${pending ? "border-dashed border-primary/50 opacity-80" : "border-border"}`}
    >
      {images && images.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {images.map((image, index) => (
            <ViewImageButton
              // biome-ignore lint/suspicious/noArrayIndexKey: message images never reorder
              key={index}
              viewKey={viewKey?.(index)}
              label={`screenshot ${index + 1}`}
              className="max-w-full"
            >
              <img
                src={imageSource(image)}
                alt={`Screenshot ${index + 1} attached to message`}
                className="h-36 w-64 max-w-full rounded border border-border bg-muted object-contain"
              />
            </ViewImageButton>
          ))}
        </div>
      )}
      {shownText && (
        <div onCopy={copyMentions}>
          <Markdown text={shownText} mentions={mentions} />
        </div>
      )}
    </div>
  );
}

function Note({ children }: { children: ReactNode }) {
  return (
    <p className="mb-1 flex items-center justify-end gap-1 text-[0.7rem] text-muted-foreground">
      {children}
    </p>
  );
}

export function UserMessage({
  message,
  mentions,
}: {
  message: ChatMessage;
  mentions: MentionContext;
}) {
  const report = message.images?.length
    ? null
    : parseWorkerReportText(message.text);
  if (report) return <WorkerReportMessage report={report} />;
  return (
    <article className="group/message">
      {message.steered && (
        <Note>
          <Navigation aria-hidden="true" className="size-3" />
          Steered
        </Note>
      )}
      <Bubble
        text={message.text}
        images={message.images}
        mentions={mentions}
        viewKey={(index) => `${message.id}:${index}`}
      />
      <MessageMeta
        sentAt={message.sentAt}
        tokens={message.tokens}
        className="mt-1 justify-end"
      />
    </article>
  );
}

/** Steers waiting for Pi stay pinned below the live reply until delivered. */
export function PendingSteers({
  state,
  mentions,
  onEdit,
  onSendNow,
}: {
  state: Pick<
    SessionView,
    | "steered"
    | "steeringId"
    | "queue"
    | "recall"
    | "sendNow"
    | "stopping"
    | "queueEdit"
  >;
  mentions: MentionContext;
  onEdit: (id: string) => void;
  onSendNow: () => void;
}) {
  const sending = state.queue.find(({ id }) => id === state.steeringId);
  const sendingParts = sending ? steerParts(sending) : [];
  const pending = [...state.steered.flatMap(steerParts), ...sendingParts];
  if (!pending.length) return null;
  const busy = Boolean(
    state.steeringId || state.recall || state.sendNow || state.stopping,
  );
  return (
    <ul aria-label="Steering messages waiting to send" className="space-y-3">
      {pending.map((item, index) => (
        <li key={item.id}>
          <Note>
            {sendingParts.includes(item) ? (
              <>
                <LoaderCircle
                  aria-hidden="true"
                  className="size-3 motion-safe:animate-spin"
                />
                Sending steer…
              </>
            ) : state.sendNow ? (
              <>
                <LoaderCircle
                  aria-hidden="true"
                  className="size-3 motion-safe:animate-spin"
                />
                Stopping to send now…
              </>
            ) : (
              <>
                <Clock aria-hidden="true" className="size-3" />
                Steer queued · sends after the current step
              </>
            )}
          </Note>
          <div className="flex items-center justify-end gap-1">
            {!sendingParts.includes(item) && (
              <div className="flex shrink-0 gap-0.5">
                <HoverCard
                  content="Edit (takes it back from the agent)"
                  side="top"
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Edit steer ${index + 1}`}
                    disabled={busy || Boolean(state.queueEdit)}
                    onClick={() => onEdit(item.id)}
                  >
                    <Pencil aria-hidden="true" />
                  </Button>
                </HoverCard>
                <HoverCard
                  content="Send now (stops the agent and sends waiting steers)"
                  side="top"
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Send steer ${index + 1} now`}
                    disabled={busy}
                    onClick={onSendNow}
                  >
                    <SendHorizontal aria-hidden="true" />
                  </Button>
                </HoverCard>
              </div>
            )}
            <Bubble
              text={item.text}
              images={item.images}
              mentions={mentions}
              pending
            />
          </div>
        </li>
      ))}
    </ul>
  );
}
