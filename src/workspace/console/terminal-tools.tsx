import { ArrowDown, ArrowUp, ChevronDown, Search, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ExtendingText } from "@/components/ui/extending-text";
import { HoverCard } from "@/components/ui/hover-card";
import { Input } from "@/components/ui/input";

export type TerminalControls = {
  find: (query: string, backwards: boolean, repeat: boolean) => boolean;
  focus: () => void;
  clear: () => void;
  copy: () => void;
  paste: () => void;
  quote: () => void;
};

function focusSearch(input: HTMLInputElement | null) {
  input?.select();
  input?.focus();
}

export function TerminalTools({
  controls,
  directory,
  replay,
  onReplay,
  canReplay,
  canPaste,
  canCopy,
  searchOpen,
  onSearchChange,
}: {
  controls: TerminalControls | null;
  directory: string;
  replay: string;
  onReplay: () => void;
  canReplay: boolean;
  canPaste: boolean;
  canCopy: boolean;
  searchOpen: boolean;
  onSearchChange: (open: boolean) => void;
}) {
  const [query, setQuery] = useState("");
  const [noMatch, setNoMatch] = useState(false);

  function find(value: string, previous: boolean, repeat: boolean) {
    setNoMatch(Boolean(value) && !controls?.find(value, previous, repeat));
  }

  function closeSearch() {
    onSearchChange(false);
    controls?.focus();
  }

  return (
    <>
      <div className="flex shrink-0 items-center gap-1 pr-1 text-xs text-muted-foreground">
        <p className="min-w-0 flex-1 font-mono">
          <ExtendingText>{directory}</ExtendingText>
        </p>
        <HoverCard content="Find in terminal (Ctrl+F)" side="top">
          <Button
            size="icon-xs"
            variant="ghost"
            disabled={!controls}
            aria-label="Find in terminal"
            aria-keyshortcuts="Control+F"
            aria-expanded={searchOpen}
            onClick={() => onSearchChange(!searchOpen)}
          >
            <Search aria-hidden="true" />
          </Button>
        </HoverCard>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="xs" variant="ghost" aria-label="Terminal actions">
              <ChevronDown aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="end">
            <DropdownMenuItem onSelect={onReplay} disabled={!canReplay}>
              {replay}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={controls?.clear} disabled={!controls}>
              Clear scrollback
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={controls?.copy}
              disabled={!canCopy}
              aria-keyshortcuts="Control+Shift+C"
            >
              Copy selection{" "}
              <span className="ml-auto pl-2 text-xs text-muted-foreground">
                Ctrl+Shift+C
              </span>
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={controls?.paste}
              disabled={!canPaste}
              aria-keyshortcuts="Control+Shift+V"
            >
              Paste{" "}
              <span className="ml-auto pl-2 text-xs text-muted-foreground">
                Ctrl+Shift+V
              </span>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={controls?.quote} disabled={!canCopy}>
              Quote selection in message
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {searchOpen && (
        <search
          className="flex min-w-0 shrink-0 items-center gap-1 pr-1 pb-1"
          aria-label="Find in terminal"
        >
          <Input
            ref={focusSearch}
            value={query}
            aria-label="Find text in terminal"
            placeholder="Find in terminal…"
            className="min-w-0 flex-1"
            onChange={(event) => {
              setQuery(event.target.value);
              find(event.target.value, false, false);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                closeSearch();
              } else if (event.key === "Enter") {
                event.preventDefault();
                find(query, event.shiftKey, true);
              }
            }}
          />
          {noMatch && (
            <span
              role="status"
              className="shrink-0 text-xs text-muted-foreground"
            >
              No matches
            </span>
          )}
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Previous match"
            aria-keyshortcuts="Shift+Enter"
            disabled={!query}
            onClick={() => find(query, true, true)}
          >
            <ArrowUp aria-hidden="true" />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Next match"
            aria-keyshortcuts="Enter"
            disabled={!query}
            onClick={() => find(query, false, true)}
          >
            <ArrowDown aria-hidden="true" />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Close terminal search"
            aria-keyshortcuts="Escape"
            onClick={closeSearch}
          >
            <X aria-hidden="true" />
          </Button>
        </search>
      )}
    </>
  );
}
