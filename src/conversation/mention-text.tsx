import type { ClipboardEvent } from "react";
import { HoverCard } from "../components/ui/hover-card";
import {
  CHIP_CLASS,
  type Chip,
  iconPaths,
  type MentionContext,
  serialize,
} from "./mention-editor";

function openerOf(chip: Chip, context: MentionContext) {
  const { target } = chip;
  const { openSession, openFile } = context;
  if (chip.kind === "session" && openSession) return () => openSession(target);
  if (chip.kind === "file" && openFile) return () => openFile(target);
  return undefined;
}

/** A sent `@` file, `#` session or `/` skill mention, shown as in the composer. */
export function MentionChip({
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
      <HoverCard content={chip.title}>
        <span data-token={chip.token} className={CHIP_CLASS}>
          {content}
        </span>
      </HoverCard>
    );
  const action = chip.kind === "session" ? "Open session" : "Open file";
  return (
    <HoverCard
      content={`${action}: ${chip.kind === "file" ? chip.target : chip.label}`}
    >
      <button
        type="button"
        data-token={chip.token}
        className={`${CHIP_CLASS} cursor-pointer hover:border-primary/50 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none`}
        onClick={open}
      >
        {content}
      </button>
    </HoverCard>
  );
}

/** Copies a selection inside the message with chips as their raw tokens. */
export function copyMentions(event: ClipboardEvent<HTMLElement>) {
  const selection = getSelection();
  if (!selection?.rangeCount) return;
  const range = selection.getRangeAt(0);
  if (!event.currentTarget.contains(range.commonAncestorContainer)) return;
  event.clipboardData.setData(
    "text/plain",
    serialize(range.cloneContents()).replace(/^\n+/, ""),
  );
  event.preventDefault();
}
