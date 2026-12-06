import { type ClipboardEvent, useMemo } from "react";
import {
  CHIP_CLASS,
  type Chip,
  iconPaths,
  type MentionContext,
  segmentsOf,
  serialize,
} from "./mention-editor";

function openerOf(chip: Chip, context: MentionContext) {
  const { target } = chip;
  const { openSession, openFile } = context;
  if (chip.kind === "session" && openSession) return () => openSession(target);
  if (chip.kind === "file" && openFile) return () => openFile(target);
  return undefined;
}

function MentionChip({
  chip,
  context,
}: {
  chip: Chip;
  context: MentionContext;
}) {
  const open = openerOf(chip, context);
  const content = (
    <>
      <svg
        aria-hidden="true"
        className="shrink-0 text-muted-foreground"
        viewBox="0 0 24 24"
        width="12"
        height="12"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d={iconPaths[chip.kind]} />
      </svg>
      <span aria-hidden="true" className="truncate">
        {chip.label}
      </span>
      <span className="sr-only">{chip.title}</span>
    </>
  );
  if (!open)
    return (
      <span data-token={chip.token} title={chip.title} className={CHIP_CLASS}>
        {content}
      </span>
    );
  const action = chip.kind === "session" ? "Open session" : "Open file";
  return (
    <button
      type="button"
      data-token={chip.token}
      title={`${action}: ${chip.kind === "file" ? chip.target : chip.label}`}
      className={`${CHIP_CLASS} cursor-pointer hover:border-primary/50 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none`}
      onClick={open}
    >
      {content}
    </button>
  );
}

/** Copies a selection inside the message with chips as their raw tokens. */
export function copyMentions(event: ClipboardEvent<HTMLElement>) {
  const selection = getSelection();
  if (!selection?.rangeCount) return;
  const range = selection.getRangeAt(0);
  if (!event.currentTarget.contains(range.commonAncestorContainer)) return;
  event.clipboardData.setData("text/plain", serialize(range.cloneContents()));
  event.preventDefault();
}

/** Keys each segment by its offset in the text, which stays stable across renders. */
function keyedSegments(text: string, context: MentionContext) {
  const keyed: { key: number; segment: string | Chip }[] = [];
  let at = 0;
  for (const segment of segmentsOf(text, context, true)) {
    keyed.push({ key: at, segment });
    at += typeof segment === "string" ? segment.length : segment.token.length;
  }
  return keyed;
}

/** Sent prompt text with `@` files, `#` sessions and `/` skills shown as composer chips. */
export function MentionText({
  text,
  context,
}: {
  text: string;
  context: MentionContext;
}) {
  const keyed = useMemo(() => keyedSegments(text, context), [text, context]);
  return keyed.map(({ key, segment }) =>
    typeof segment === "string" ? (
      <span key={key}>{segment}</span>
    ) : (
      <MentionChip key={key} chip={segment} context={context} />
    ),
  );
}
