import { ChevronDown, ChevronUp, X } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useConversationAction } from "./chat-actions";
import {
  readConversationSetting,
  writeConversationSetting,
} from "./conversation-storage";

export type TranscriptEntry = {
  id: string;
  index: number;
  kind: "user" | "assistant" | "compaction";
  text: string;
};

export function useBookmarks(sessionId: string | null, durable: boolean) {
  const [bookmarks, setBookmarks] = useState(new Map<string, string[]>());
  const key = `bookmarks:${sessionId}`;
  const saved =
    durable && !bookmarks.has(key) ? readConversationSetting(key) : undefined;
  const ids =
    bookmarks.get(key) ??
    (Array.isArray(saved)
      ? saved.filter((id): id is string => typeof id === "string")
      : []);
  return {
    ids,
    toggle(id: string) {
      if (!sessionId) return;
      const next = ids.includes(id)
        ? ids.filter((entry) => entry !== id)
        : [...ids, id];
      setBookmarks(new Map(bookmarks).set(key, next));
      if (durable) writeConversationSetting(key, next);
    },
  };
}

function excerpt(text: string, query = "") {
  const match = text.toLowerCase().indexOf(query.toLowerCase());
  const start = Math.max(0, match - 28);
  return `${start ? "…" : ""}${text.slice(start, start + 140).replace(/\s+/g, " ")}${text.length > start + 140 ? "…" : ""}`;
}

const focusComposer = () =>
  document.getElementById("prompt")?.focus({ preventScroll: true });

/**
 * Find, prompt and bookmark panels for the conversation. Nothing shows until
 * the user opens a panel with a shortcut or from Commands (Ctrl+K).
 */
export function TranscriptControls({
  entries,
  bookmarks,
  reveal,
  currentAnchor,
  jumpLatest,
  collapseTools,
  toggleTimestamps,
}: {
  entries: readonly TranscriptEntry[];
  bookmarks: readonly string[];
  reveal: (entry: TranscriptEntry, focus?: boolean) => void;
  currentAnchor: () => string | undefined;
  jumpLatest: () => void;
  collapseTools: () => void;
  toggleTimestamps: () => void;
}) {
  const [tab, setTab] = useState<"find" | "outline" | "bookmarks" | null>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLElement>(null);
  const showList = (next: "outline" | "bookmarks") => {
    setTab(next);
    // Focus the first entry, or Close when the list is empty, so Escape works.
    requestAnimationFrame(() => {
      const root = panel.current;
      (
        root?.querySelector<HTMLElement>("[data-entry]") ??
        root?.querySelector<HTMLElement>("button")
      )?.focus();
    });
  };
  const trimmed = query.trim().toLowerCase();
  const matches = useMemo(
    () =>
      trimmed
        ? entries.filter(({ text }) => text.toLowerCase().includes(trimmed))
        : [],
    [entries, trimmed],
  );
  const prompts = entries.filter(({ kind }) => kind === "user");
  const listed =
    tab === "outline"
      ? prompts
      : entries.filter(({ id }) => bookmarks.includes(id));
  const close = () => {
    setTab(null);
    focusComposer();
  };

  function movePrompt(direction: -1 | 1) {
    const current =
      entries.find(({ id }) => id === currentAnchor())?.index ?? entries.length;
    const target =
      direction < 0
        ? prompts.filter(({ index }) => index < current).at(-1)
        : prompts.find(({ index }) => index > current);
    if (target) reveal(target);
  }

  function step(direction: -1 | 1) {
    if (!matches.length) return;
    const index =
      active < 0
        ? direction > 0
          ? 0
          : matches.length - 1
        : (active + direction + matches.length) % matches.length;
    setActive(index);
    const target = matches[index];
    if (target) reveal(target, false);
  }

  useConversationAction((action) => {
    if (action === "find") {
      setTab("find");
      requestAnimationFrame(() => input.current?.focus());
    } else if (action === "jump-latest") jumpLatest();
    else if (action === "previous-message") movePrompt(-1);
    else if (action === "next-message") movePrompt(1);
    else if (action === "show-prompts") showList("outline");
    else if (action === "show-bookmarks") showList("bookmarks");
    else if (action === "collapse-tools") collapseTools();
    else if (action === "toggle-timestamps") toggleTimestamps();
  });

  if (!tab) return null;
  const closeButton = (
    <Button
      type="button"
      size="icon-xs"
      variant="ghost"
      aria-label={tab === "find" ? "Close find" : "Close list"}
      onClick={close}
    >
      <X aria-hidden="true" />
    </Button>
  );
  return (
    // aislop-ignore-next-line jsx-a11y/no-noninteractive-element-interactions -- Escape bubbles up from the native controls inside
    <section
      ref={panel}
      aria-label={
        tab === "find"
          ? "Find in conversation"
          : tab === "outline"
            ? "Prompts"
            : "Bookmarks"
      }
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        close();
      }}
      className="mt-2 rounded-lg border border-border bg-card p-1 shadow-float"
    >
      {tab === "find" ? (
        <div className="flex flex-wrap items-center gap-1">
          <Input
            ref={input}
            className="h-7 flex-1"
            aria-label="Find in conversation"
            placeholder="Find in conversation"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(-1);
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              step(event.shiftKey ? -1 : 1);
            }}
          />
          <span role="status" className="text-xs text-muted-foreground">
            {trimmed
              ? matches.length
                ? `${active < 0 ? "—" : active + 1} of ${matches.length} messages`
                : "No matches"
              : "Type to search"}
          </span>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label="Previous match"
            disabled={!matches.length}
            onClick={() => step(-1)}
          >
            <ChevronUp aria-hidden="true" />
          </Button>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label="Next match"
            disabled={!matches.length}
            onClick={() => step(1)}
          >
            <ChevronDown aria-hidden="true" />
          </Button>
          {closeButton}
          {active >= 0 && matches[active] && (
            <p className="w-full px-1 break-words text-xs text-muted-foreground">
              {excerpt(matches[active].text, trimmed)}
            </p>
          )}
        </div>
      ) : (
        <>
          <div className="flex items-center justify-between pl-2">
            <span className="text-xs font-semibold text-muted-foreground">
              {tab === "outline" ? "Prompts" : "Bookmarks"}
            </span>
            {closeButton}
          </div>
          <div className="max-h-40 overflow-auto">
            {listed.length === 0 && (
              <p className="px-2 py-1 text-xs text-muted-foreground">
                {tab === "outline"
                  ? "No prompts yet."
                  : "Bookmark a message to find it here."}
              </p>
            )}
            {listed.map((entry) => (
              <Button
                key={entry.id}
                data-entry=""
                type="button"
                size="xs"
                variant="ghost"
                className="flex w-full justify-start overflow-hidden"
                onClick={() => {
                  setTab(null);
                  reveal(entry);
                }}
              >
                <span className="truncate">
                  {excerpt(entry.text) ||
                    (entry.kind === "user" ? "Image prompt" : "Tool activity")}
                </span>
              </Button>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
