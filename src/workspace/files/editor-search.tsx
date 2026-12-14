import { ArrowDown, ArrowUp, X } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ShortcutIconButton } from "@/components/ui/shortcut-icon-button";
import type { EditorJump } from "./code-editor";
import { lineOffsets } from "./file-position";

export type EditorSearchMode = "find" | "replace" | "line";

function match(text: string, query: string, from: number, previous: boolean) {
  if (!query) return -1;
  if (previous) {
    return (from > 0 ? text.lastIndexOf(query, from - 1) : -1) < 0
      ? text.lastIndexOf(query)
      : text.lastIndexOf(query, from - 1);
  }
  const next = text.indexOf(query, from);
  return next < 0 ? text.indexOf(query) : next;
}

export function EditorSearch({
  mode,
  text,
  cursor,
  onJump,
  onEdit,
  onClose,
}: {
  mode: EditorSearchMode;
  text: string;
  cursor: number;
  onJump: (jump: EditorJump) => void;
  onEdit?: ((text: string) => void) | undefined;
  onClose: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
  }, []);
  const [query, setQuery] = useState("");
  const [replacement, setReplacement] = useState("");
  const [index, setIndex] = useState(-1);
  const found = query.length > 0 && text.includes(query);
  const choose = (at: number) => {
    setIndex(at);
    if (at >= 0)
      onJump({
        from: at,
        to: at + query.length,
        line: text.slice(0, at).split("\n").length,
      });
  };
  const next = (previous = false) => {
    if (mode === "line") {
      const start = Number(query);
      if (!Number.isSafeInteger(start) || start < 1) return;
      const at = lineOffsets(text, { start, end: start, column: 1 });
      onJump({ from: at.from, to: at.to, line: at.start });
      onClose();
    } else {
      choose(
        match(
          text,
          query,
          index < 0 ? cursor : previous ? index : index + query.length,
          previous,
        ),
      );
    }
  };
  const inputKeys = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    } else if (event.key === "Enter" && event.shiftKey && mode !== "line") {
      event.preventDefault();
      next(true);
    }
  };
  return (
    <form
      className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border p-1.5"
      aria-label="Find in file"
      onSubmit={(event) => {
        event.preventDefault();
        next();
      }}
    >
      <Input
        ref={input}
        onKeyDown={inputKeys}
        aria-label={mode === "line" ? "Line number" : "Find text"}
        placeholder={mode === "line" ? "Line number" : "Find text…"}
        inputMode={mode === "line" ? "numeric" : "text"}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setIndex(-1);
        }}
        className="h-7 min-w-20 flex-1 px-2 text-xs md:text-xs"
      />
      {mode === "line" ? (
        <Button type="submit" size="sm">
          Go
        </Button>
      ) : (
        <>
          {query && !found && (
            <span role="status" className="text-xs text-muted-foreground">
              No matches
            </span>
          )}
          <ShortcutIconButton
            type="button"
            label="Previous match"
            shortcut="Shift+Enter"
            aria-keyshortcuts="Shift+Enter"
            disabled={!found}
            onClick={() => next(true)}
          >
            <ArrowUp aria-hidden="true" />
          </ShortcutIconButton>
          <ShortcutIconButton
            type="submit"
            label="Next match"
            shortcut="Enter"
            aria-keyshortcuts="Enter"
            disabled={!found}
          >
            <ArrowDown aria-hidden="true" />
          </ShortcutIconButton>
        </>
      )}
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        aria-label="Close find"
        onClick={onClose}
      >
        <X aria-hidden="true" />
      </Button>
      {mode === "replace" && onEdit && (
        <div className="flex basis-full items-center gap-1">
          <Input
            aria-label="Replacement text"
            onKeyDown={inputKeys}
            placeholder="Replace with…"
            value={replacement}
            onChange={(event) => setReplacement(event.target.value)}
            className="h-7 min-w-20 flex-1 px-2 text-xs md:text-xs"
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!found}
            onClick={() => {
              const at =
                index >= 0 && text.startsWith(query, index)
                  ? index
                  : match(text, query, cursor, false);
              if (at < 0) return;
              onEdit(
                text.slice(0, at) + replacement + text.slice(at + query.length),
              );
              setIndex(-1);
              onJump({
                from: at,
                to: at + replacement.length,
                line: text.slice(0, at).split("\n").length,
              });
            }}
          >
            Replace
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!found}
            onClick={() => {
              onEdit(text.replaceAll(query, () => replacement));
              setIndex(-1);
            }}
          >
            Replace all
          </Button>
        </div>
      )}
    </form>
  );
}
