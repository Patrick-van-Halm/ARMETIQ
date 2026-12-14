import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ExtendingText } from "@/components/ui/extending-text";
import type { LiveSubagent, TimelineItem } from "../engine/pi-events";
import { resumeEvidence } from "./session-resume-evidence";

export function SessionResume({
  items,
  running,
  latestInView,
  workers,
  checkout,
  onDraft,
  onJump,
}: {
  items: readonly TimelineItem[];
  running: boolean;
  /** The end of the transcript is on screen, so the latest reply is too. */
  latestInView: boolean;
  workers: readonly LiveSubagent[];
  checkout: string;
  onDraft?: ((text: string) => void) | undefined;
  onJump: (itemId: string) => void;
}) {
  const [continued, setContinued] = useState(running);
  if (running && !continued) setContinued(true);
  if (continued || running) return null;
  const evidence = resumeEvidence(items, workers);
  const { unresolved, interrupted, waiting, stackItemId } = evidence;
  const result = latestInView ? undefined : evidence.result;
  if (!result && !unresolved && !interrupted.length && !waiting.length)
    return null;

  const draft =
    unresolved &&
    onDraft &&
    (() => {
      onDraft(
        [
          `Start a new assignment in ${checkout} using the saved context from ${unresolved.label}.`,
          unresolved.task && `Original task:\n${unresolved.task}`,
          unresolved.question &&
            `Saved question:\n${unresolved.question}\nMy answer: `,
          !unresolved.question &&
            "Verify what already changed before continuing. Do only the unfinished work.",
        ]
          .filter(Boolean)
          .join("\n\n"),
      );
    });

  return (
    <section
      aria-label="Where you left off"
      className="space-y-0.5 border-b border-border pb-2 text-xs"
    >
      {result && (
        <div className="flex items-center gap-x-2">
          <p className="min-w-0 flex-1 text-muted-foreground">
            <ExtendingText>
              {result.label}: {result.text}
            </ExtendingText>
          </p>
          <Button
            type="button"
            size="xs"
            variant="link"
            className="shrink-0"
            onClick={() => onJump(result.id)}
          >
            Jump to {result.label === "Latest reply" ? "reply" : "report"}
          </Button>
        </div>
      )}
      {unresolved && (
        <div className="flex flex-wrap items-center gap-x-2">
          <p className="min-w-0 flex-1 basis-44 truncate text-warning">
            {unresolved.question
              ? `Saved question · ${unresolved.label}: ${unresolved.question}`
              : `No final outcome · ${unresolved.label}`}
          </p>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => onJump(unresolved.itemId)}
          >
            Jump to {unresolved.question ? "question" : "assignment"}
          </Button>
          {draft && (
            <Button type="button" size="xs" variant="outline" onClick={draft}>
              Draft new assignment
            </Button>
          )}
        </div>
      )}
      {(interrupted.length > 0 || waiting.length > 0) && (
        <div className="flex flex-wrap items-center gap-x-2">
          <p className="min-w-0 flex-1 basis-44 wrap-anywhere text-warning">
            {[
              interrupted.length &&
                `Interrupted: ${interrupted.map(({ repo }) => repo).join(", ")}`,
              waiting.length &&
                `Question saved: ${waiting.map(({ repo }) => repo).join(", ")}`,
            ]
              .filter(Boolean)
              .join(" · ")}
            . See Repository work for next steps.
          </p>
          {stackItemId && stackItemId !== result?.id && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => onJump(stackItemId)}
            >
              Jump to repository work
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
