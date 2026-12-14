import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  Bookmark,
  ChevronDown,
  ChevronUp,
  Clock,
  List,
  ListCollapse,
  MessageSquareText,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { HoverCard } from "@/components/ui/hover-card";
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

export function TranscriptControls({
  entries,
  bookmarks,
  reveal,
  currentAnchor,
  jumpLatest,
  collapseTools,
  showTimestamps,
  toggleTimestamps,
  runningReply,
  children,
}: {
  children: React.ReactNode;
  entries: readonly TranscriptEntry[];
  bookmarks: readonly string[];
  reveal: (entry: TranscriptEntry, focus?: boolean) => void;
  runningReply: string | undefined;
  currentAnchor: () => string | undefined;
  jumpLatest: () => void;
  collapseTools: () => void;
  showTimestamps: boolean;
  toggleTimestamps: () => void;
}) {
  const [tab, setTab] = useState<"find" | "outline" | "bookmarks" | null>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const findButton = useRef<HTMLButtonElement>(null);
  const focusFind = useRef(false);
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
  const latest = [...entries]
    .reverse()
    .find(
      ({ id, kind, text }) =>
        id !== runningReply && kind === "assistant" && Boolean(text.trim()),
    );
  const search = () => {
    setTab("find");
    requestAnimationFrame(() => input.current?.focus());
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
    if (action === "find") search();
    else if (action === "jump-latest") jumpLatest();
    else if (action === "previous-message") movePrompt(-1);
    else if (action === "next-message") movePrompt(1);
  });

  return (
    <div className="@container rounded-b-md border-b border-border bg-background px-1 pb-1">
      <div className="flex flex-nowrap items-center gap-1">
        <HoverCard content="Find in conversation (Ctrl+F)" side="bottom">
          <Button
            ref={findButton}
            type="button"
            size="xs"
            variant="ghost"
            className="shrink-0"
            aria-label="Find"
            aria-expanded={tab === "find"}
            aria-keyshortcuts="Control+F"
            onClick={search}
          >
            <Search aria-hidden="true" />
            <span className="hidden @sm:inline">Find</span>
          </Button>
        </HoverCard>
        {([-1, 1] as const).map((step) => {
          const next = step === 1;
          const Icon = next ? ArrowDown : ArrowUp;
          return (
            <HoverCard
              key={step}
              content={next ? "Next prompt (Alt+↓)" : "Previous prompt (Alt+↑)"}
              side="bottom"
            >
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                className="shrink-0"
                aria-label={next ? "Next prompt" : "Previous prompt"}
                aria-keyshortcuts={next ? "Alt+ArrowDown" : "Alt+ArrowUp"}
                disabled={!prompts.length}
                onClick={() => movePrompt(step)}
              >
                <Icon aria-hidden="true" />
              </Button>
            </HoverCard>
          );
        })}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="shrink-0"
              aria-label="View options"
            >
              <SlidersHorizontal aria-hidden="true" />
              <span className="hidden @sm:inline">View</span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            className="w-60"
            onCloseAutoFocus={(event) => {
              if (!focusFind.current) return;
              focusFind.current = false;
              event.preventDefault();
              input.current?.focus();
            }}
          >
            <DropdownMenuItem
              onSelect={() => setTab(tab === "outline" ? null : "outline")}
            >
              <List aria-hidden="true" /> Prompts
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => setTab(tab === "bookmarks" ? null : "bookmarks")}
            >
              <Bookmark aria-hidden="true" /> Bookmarks
            </DropdownMenuItem>
            {latest && (
              <DropdownMenuItem onSelect={() => reveal(latest)}>
                <MessageSquareText aria-hidden="true" /> Latest answer
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={jumpLatest}>
              <ArrowDownToLine aria-hidden="true" /> Jump to latest
              <DropdownMenuShortcut>Ctrl+End</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={collapseTools}>
              <ListCollapse aria-hidden="true" /> Collapse tools
            </DropdownMenuItem>
            <DropdownMenuItem
              role="menuitemcheckbox"
              aria-checked={showTimestamps}
              onSelect={toggleTimestamps}
            >
              <Clock aria-hidden="true" /> Timestamps
              <DropdownMenuShortcut>
                {showTimestamps ? "On" : "Off"}
              </DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => {
                focusFind.current = true;
                setTab("find");
              }}
            >
              <Search aria-hidden="true" /> Find
              <DropdownMenuShortcut>Ctrl+F</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!prompts.length}
              onSelect={() => movePrompt(-1)}
            >
              <ArrowUp aria-hidden="true" /> Previous prompt
              <DropdownMenuShortcut>Alt+↑</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!prompts.length}
              onSelect={() => movePrompt(1)}
            >
              <ArrowDown aria-hidden="true" /> Next prompt
              <DropdownMenuShortcut>Alt+↓</DropdownMenuShortcut>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <div className="ml-auto flex shrink-0 items-center">{children}</div>
      </div>
      {tab === "find" && (
        <div className="flex flex-wrap items-center gap-1 px-1 py-1">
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
              if (event.key === "Escape") {
                event.preventDefault();
                setTab(null);
                findButton.current?.focus();
              }
              if (event.key === "Enter") {
                event.preventDefault();
                step(event.shiftKey ? -1 : 1);
              }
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
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label="Close find"
            onClick={() => {
              setTab(null);
              findButton.current?.focus();
            }}
          >
            <X aria-hidden="true" />
          </Button>
          {active >= 0 && matches[active] && (
            <p className="w-full break-words text-xs text-muted-foreground">
              {excerpt(matches[active].text, trimmed)}
            </p>
          )}
        </div>
      )}
      {(tab === "outline" || tab === "bookmarks") && (
        <div className="max-h-40 overflow-auto px-1 py-1">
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
      )}
    </div>
  );
}
