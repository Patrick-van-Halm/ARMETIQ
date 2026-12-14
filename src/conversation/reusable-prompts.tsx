import { BookOpen, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ExtendingText } from "@/components/ui/extending-text";
import { Input } from "@/components/ui/input";
import {
  readConversationSetting,
  writeConversationSetting,
} from "./conversation-storage";

function readSaved() {
  const value = readConversationSetting("reusable-prompts");
  return Array.isArray(value)
    ? value.filter((text): text is string => typeof text === "string")
    : [];
}

/** Saved prompts, shown at the top of the composer like questions and loop prompts. */
export function ReusablePrompts({
  draft,
  onInsert,
  onClose,
}: {
  draft: string;
  onInsert: (text: string) => void;
  onClose: () => void;
}) {
  const root = useRef<HTMLElement>(null);
  const [query, setQuery] = useState("");
  const [saved, setSaved] = useState(readSaved);
  const candidate = draft.trim();
  const matches = saved.filter((text) =>
    text.toLowerCase().includes(query.trim().toLowerCase()),
  );
  useEffect(() => {
    root.current?.querySelector("input")?.focus({ preventScroll: true });
  }, []);
  function save(next: string[]) {
    setSaved(next);
    writeConversationSetting("reusable-prompts", next);
  }
  return (
    // aislop-ignore-next-line jsx-a11y/no-noninteractive-element-interactions -- Escape and Enter bubble up from the native controls inside
    <section
      ref={root}
      aria-labelledby="saved-prompts-heading"
      className="max-h-[min(22rem,50dvh)] space-y-2 overflow-y-auto px-3 pt-2.5 pb-2"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        } else if (
          event.key === "Enter" &&
          event.target instanceof HTMLInputElement
        ) {
          // Enter in the search box inserts the first match instead of sending.
          event.preventDefault();
          const first = matches[0];
          if (first) {
            onInsert(first);
            onClose();
          }
        }
      }}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2
            id="saved-prompts-heading"
            className="flex items-center gap-1.5 text-sm font-medium"
          >
            <BookOpen aria-hidden="true" className="size-4" />
            Saved prompts
          </h2>
          <p className="text-xs text-muted-foreground">
            Saved on this device. Don’t save secrets here.
          </p>
        </div>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          aria-label="Close saved prompts"
          aria-keyshortcuts="Escape"
          onClick={onClose}
        >
          <X aria-hidden="true" /> Close
          <span className="font-normal text-muted-foreground">Esc</span>
        </Button>
      </div>
      <div className="flex flex-wrap gap-1">
        <Input
          className="min-w-32 flex-1"
          aria-label="Search saved prompts"
          placeholder="Search saved prompts"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={
            !candidate || candidate.length > 10_000 || saved.includes(candidate)
          }
          onClick={() => save([candidate, ...saved].slice(0, 40))}
        >
          Save current draft
        </Button>
      </div>
      {matches.length ? (
        <ul aria-label="Matching saved prompts" className="text-xs">
          {matches.map((text) => (
            <li key={text} className="flex gap-1 border-b border-border">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                className="min-w-0 flex-1 justify-start"
                onClick={() => {
                  onInsert(text);
                  onClose();
                }}
              >
                <ExtendingText>{text}</ExtendingText>
              </Button>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={`Remove saved prompt: ${text.slice(0, 60)}`}
                onClick={() => save(saved.filter((item) => item !== text))}
              >
                <Trash2 aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p role="status" className="text-xs text-muted-foreground">
          {saved.length
            ? "No matching prompts."
            : "Save a draft you want to use again."}
        </p>
      )}
    </section>
  );
}
