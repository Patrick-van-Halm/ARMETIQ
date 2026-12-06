import { Clock, LoaderCircle, Navigation } from "lucide-react";
import type { ReactNode } from "react";
import { type ChatImage, imageSource } from "../engine/chat-image";
import type { ChatMessage } from "../engine/pi-events";
import type { SessionView } from "../engine/pi-workspace-state";
import type { MentionContext } from "./mention-editor";
import { copyMentions, MentionText } from "./mention-text";
import { MessageMeta } from "./message-meta";

function Bubble({
  text,
  images,
  mentions,
  pending,
}: {
  text: string;
  images: ChatImage[] | undefined;
  mentions: MentionContext;
  pending?: boolean;
}) {
  return (
    <div
      className={`ml-auto w-fit max-w-[85%] space-y-2 rounded-lg border bg-card px-3.5 py-2.5 ${pending ? "border-dashed border-primary/50 opacity-80" : "border-border"}`}
    >
      {images && images.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {images.map((image, index) => (
            <img
              // biome-ignore lint/suspicious/noArrayIndexKey: message images never reorder
              key={index}
              src={imageSource(image)}
              alt={`Screenshot ${index + 1} attached to message`}
              className="h-36 w-64 max-w-full rounded border border-border bg-muted object-contain"
            />
          ))}
        </div>
      )}
      {text && (
        <p
          dir="auto"
          onCopy={copyMentions}
          className="text-sm leading-6 whitespace-pre-wrap wrap-anywhere"
        >
          <MentionText text={text} context={mentions} />
        </p>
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
  return (
    <article>
      {message.steered && (
        <Note>
          <Navigation aria-hidden="true" className="size-3" />
          Steered
        </Note>
      )}
      <Bubble text={message.text} images={message.images} mentions={mentions} />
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
}: {
  state: Pick<SessionView, "steered" | "steeringId" | "queue">;
  mentions: MentionContext;
}) {
  const sending = state.queue.find(({ id }) => id === state.steeringId);
  const pending = sending ? [...state.steered, sending] : state.steered;
  if (!pending.length) return null;
  return (
    <ul aria-label="Steering messages waiting to send" className="space-y-3">
      {pending.map((item) => (
        <li key={item.id}>
          <Note>
            {item === sending ? (
              <>
                <LoaderCircle
                  aria-hidden="true"
                  className="size-3 motion-safe:animate-spin"
                />
                Sending steer…
              </>
            ) : (
              <>
                <Clock aria-hidden="true" className="size-3" />
                Steer queued · sends after the current step
              </>
            )}
          </Note>
          <Bubble
            text={item.text}
            images={item.images}
            mentions={mentions}
            pending
          />
        </li>
      ))}
    </ul>
  );
}
