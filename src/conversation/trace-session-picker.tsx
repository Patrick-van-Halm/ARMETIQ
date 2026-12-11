import { ChevronDown, X } from "lucide-react";
import { useState } from "react";
import { Button } from "../components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "../components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../components/ui/popover";
import { RevealLabel } from "../components/ui/reveal-label";
import { ago, type SessionTrace } from "./trace-runs";

const allValue = "__all__";

// Session IDs are random, so fuzzy matching would match unrelated sessions.
function contains(value: string, search: string, keywords?: string[]) {
  const needle = search.trim().toLowerCase();
  return [value, ...(keywords ?? [])].some((text) =>
    text.toLowerCase().includes(needle),
  )
    ? 1
    : 0;
}

function describe({ events }: SessionTrace, now: number) {
  const runs = events.filter(({ kind }) => kind === "run");
  const failed = runs.filter(({ status }) => status === "error").length;
  const last = Math.max(...events.map(({ startedAt }) => startedAt));
  return [
    `${runs.length} ${runs.length === 1 ? "run" : "runs"}`,
    failed ? `${failed} failed` : undefined,
    Number.isFinite(last) ? ago(last, now) : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function TraceSessionPicker({
  id,
  sessions,
  selected,
  now,
  title,
  onSelect,
}: {
  id: string;
  sessions: readonly SessionTrace[];
  selected: string | undefined;
  now: number;
  title: (id: string) => string | undefined;
  onSelect: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const name = (sessionId: string) =>
    title(sessionId) ?? `Session ${sessionId.slice(0, 8)}`;
  const shown = selected ? name(selected) : `All sessions (${sessions.length})`;

  function choose(value: string) {
    onSelect(value === allValue ? "" : value);
    setOpen(false);
    setQuery("");
  }

  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setQuery("");
        }}
      >
        <PopoverTrigger asChild>
          <Button
            id={id}
            variant="outline"
            size="sm"
            aria-label={`Session scope: ${shown}`}
            className="min-w-0 flex-1 justify-between px-2.5 font-normal"
          >
            <span className="min-w-0 truncate">{shown}</span>
            <ChevronDown aria-hidden="true" className="opacity-60" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          collisionPadding={8}
          className="max-h-(--radix-popover-content-available-height) w-96 max-w-[calc(100vw-1rem)] gap-0 p-0"
          aria-label="Choose a session"
          onEscapeKeyDown={(event) => {
            // Escape clears a search before it closes the list.
            if (!query) return;
            event.preventDefault();
            setQuery("");
          }}
        >
          <Command defaultValue={selected ?? allValue} filter={contains}>
            <CommandInput
              aria-label="Search sessions"
              placeholder="Search by title or ID…"
              value={query}
              onValueChange={setQuery}
            />
            <CommandList className="max-h-[min(22rem,50dvh)] min-h-0 flex-1">
              <CommandEmpty>No sessions match your search.</CommandEmpty>
              <CommandGroup>
                <CommandItem
                  value={allValue}
                  keywords={["all sessions"]}
                  data-checked={!selected}
                  onSelect={choose}
                >
                  All sessions
                  <span className="text-xs text-muted-foreground">
                    {sessions.length}
                  </span>
                </CommandItem>
              </CommandGroup>
              <CommandGroup heading="Recently active">
                {sessions.map((session) => (
                  <CommandItem
                    key={session.id}
                    value={session.id}
                    keywords={[title(session.id) ?? "", session.id]}
                    data-checked={selected === session.id}
                    onSelect={choose}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{name(session.id)}</span>
                      <span className="block truncate text-xs text-muted-foreground tabular-nums">
                        {describe(session, now)} · {session.id.slice(0, 8)}
                      </span>
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {selected && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Show all sessions"
          className="group/reveal relative hover:z-10 focus-visible:z-10"
          onClick={() => {
            onSelect("");
            document.getElementById(id)?.focus();
          }}
        >
          <RevealLabel className="pr-9">Show all sessions</RevealLabel>
          <X aria-hidden="true" className="relative" />
        </Button>
      )}
    </div>
  );
}
