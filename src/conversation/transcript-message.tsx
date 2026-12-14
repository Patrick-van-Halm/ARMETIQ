import { Bookmark, Copy, Pencil } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { HoverCard } from "@/components/ui/hover-card";

export function CopyConversationText({
  text,
  label,
  iconOnly = false,
}: {
  text: () => string;
  label: string;
  iconOnly?: boolean;
}) {
  const [status, setStatus] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(text());
      setStatus("Copied");
    } catch {
      setStatus("Could not copy");
    }
  }
  return (
    <HoverCard content={iconOnly ? status || label : undefined} side="top">
      <Button
        type="button"
        size={iconOnly ? "icon-xs" : "xs"}
        variant="ghost"
        aria-label={status || label}
        onClick={() => void copy()}
        onBlur={() => setStatus("")}
      >
        <Copy aria-hidden="true" />
        {iconOnly ? (
          <span className="sr-only" role="status">
            {status}
          </span>
        ) : (
          <span aria-live="polite">{status || label}</span>
        )}
      </Button>
    </HoverCard>
  );
}

export function TranscriptMessage({
  id,
  kind,
  text,
  searchTarget,
  showTimestamps,
  bookmarked,
  toggleBookmark,
  onDraft,
  children,
  running,
}: {
  id: string;
  kind: "user" | "assistant" | "compaction";
  text: string;
  searchTarget?: boolean;
  showTimestamps: boolean;
  bookmarked: boolean;
  toggleBookmark: () => void;
  onDraft: ((text: string) => void) | undefined;
  children: ReactNode;
  running: boolean;
}) {
  const content = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState<boolean>();
  const long = text.length > 3000 && !running;
  const collapsed = long && !(expanded ?? searchTarget);
  const plainText = () => {
    const paragraphs =
      content.current?.querySelectorAll<HTMLElement>("[data-reply-copy]");
    if (!paragraphs?.length) return text;
    return Array.from(paragraphs, (paragraph) => {
      const clone = paragraph.cloneNode(true);
      if (!(clone instanceof HTMLElement)) return "";
      for (const control of clone.querySelectorAll("button")) control.remove();
      for (const block of clone.querySelectorAll(
        "p, li, pre, blockquote, tr, h1, h2, h3, h4, h5, h6",
      ))
        block.append("\n");
      return clone.textContent?.trim() ?? "";
    })
      .filter(Boolean)
      .join("\n\n");
  };

  return (
    <article
      data-message={id}
      tabIndex={-1}
      aria-label={
        kind === "user"
          ? "Your message"
          : kind === "assistant"
            ? "ARMETIQ reply"
            : undefined
      }
      className={`group/message min-w-0 scroll-mt-24 rounded-sm focus-visible:outline-2 focus-visible:outline-ring ${showTimestamps ? "" : "sm:[&_time]:opacity-0 sm:hover:[&_time]:opacity-100 sm:focus-within:[&_time]:opacity-100"}`}
    >
      {collapsed ? (
        <p className="whitespace-pre-wrap break-words text-sm">
          {text.slice(0, 340)}…
        </p>
      ) : (
        <div ref={content}>{children}</div>
      )}
      {kind !== "compaction" && (
        <div
          className={`mt-1 flex flex-wrap items-center gap-1 text-muted-foreground ${bookmarked || long ? "" : "sm:opacity-0 sm:group-hover/message:opacity-100 sm:group-focus-within/message:opacity-100"}`}
        >
          {long && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              aria-expanded={!collapsed}
              onClick={() => setExpanded(collapsed)}
            >
              {collapsed ? "Show full message" : "Collapse message"}
            </Button>
          )}
          <HoverCard
            content={bookmarked ? "Remove bookmark" : "Bookmark message"}
            side="top"
          >
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={bookmarked ? "Remove bookmark" : "Bookmark message"}
              aria-pressed={bookmarked}
              onClick={toggleBookmark}
            >
              <Bookmark
                aria-hidden="true"
                className={bookmarked ? "fill-current" : undefined}
              />
            </Button>
          </HoverCard>
          {kind === "assistant" && text && !running && (
            <>
              <CopyConversationText
                text={() => text}
                label="Copy Markdown"
                iconOnly
              />
              {!collapsed && (
                <CopyConversationText
                  text={plainText}
                  label="Copy reply as plain text"
                />
              )}
            </>
          )}
          {kind === "user" && text && onDraft && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => onDraft(text)}
            >
              <Pencil aria-hidden="true" /> Use as draft
            </Button>
          )}
        </div>
      )}
    </article>
  );
}
