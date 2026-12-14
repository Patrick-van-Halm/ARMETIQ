import { X } from "lucide-react";
import { Tabs } from "radix-ui";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { HoverCard } from "@/components/ui/hover-card";
import type { TerminalStatus } from "./console-layout";

const statusLabels: Record<TerminalStatus, string> = {
  idle: "Not started",
  starting: "Starting",
  running: "Running",
  finished: "Finished",
  failed: "Failed",
};

const statusColors: Record<TerminalStatus, string> = {
  idle: "bg-muted-foreground/50",
  starting: "bg-warning",
  running: "bg-primary",
  finished: "bg-success",
  failed: "bg-destructive",
};

function focusName(input: HTMLInputElement | null) {
  input?.focus();
  input?.select();
}

export function ConsoleTabItem({
  id,
  directory,
  label,
  active,
  status,
  unread,
  onRename,
  onClose,
}: {
  id: string;
  directory: string;
  label: string;
  active: boolean;
  status: TerminalStatus;
  unread: boolean;
  onRename: (name: string) => void;
  onClose: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const stateLabel = `${statusLabels[status]}${unread ? " while you were away" : ""}`;

  function finish(name: string | undefined, restoreFocus = false) {
    const trimmed = name?.trim();
    if (trimmed && trimmed !== label) onRename(trimmed);
    setEditing(false);
    if (restoreFocus) requestAnimationFrame(() => trigger.current?.focus());
  }

  return (
    <div
      className={`flex shrink-0 items-center border-b-2 pr-1 text-xs focus-within:bg-muted hover:bg-muted ${active ? "border-primary text-foreground" : "border-transparent text-muted-foreground"}`}
    >
      <HoverCard
        content={`${label} · ${stateLabel}\n${directory}\nDouble-click or press F2 to rename; Delete to close.`}
        side="top"
      >
        <Tabs.Trigger
          ref={trigger}
          value={id}
          data-console-tab={id}
          hidden={editing}
          aria-label={`${label} · ${stateLabel}`}
          aria-keyshortcuts="F2 Delete"
          className="h-full max-w-48 truncate px-3 text-left outline-none hover:text-foreground focus-visible:text-foreground focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
          onDoubleClick={() => setEditing(true)}
          onKeyDown={(event) => {
            if (event.key === "F2") {
              event.preventDefault();
              setEditing(true);
            } else if (event.key === "Delete") {
              event.preventDefault();
              onClose();
            }
          }}
        >
          <span
            aria-hidden="true"
            className={`mr-1.5 inline-block size-1.5 rounded-full align-middle ${statusColors[status]} ${unread ? "ring-2 ring-current ring-offset-1 ring-offset-card" : ""}`}
          />
          {label}
        </Tabs.Trigger>
      </HoverCard>
      {editing && (
        <HoverCard content="Enter to save; Escape to cancel" side="top">
          <input
            ref={focusName}
            aria-label="Terminal tab name"
            defaultValue={label}
            maxLength={80}
            className="mx-1.5 w-36 rounded border border-ring bg-background px-1.5 py-0.5 text-foreground outline-none"
            onBlur={(event) => finish(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter" || event.key === "Escape") {
                event.preventDefault();
                finish(
                  event.key === "Enter" ? event.currentTarget.value : undefined,
                  true,
                );
              }
            }}
          />
        </HoverCard>
      )}
      <HoverCard content={"Close tab"} align="end">
        <Button
          size="icon-xs"
          variant="ghost"
          tabIndex={-1}
          aria-label={`Close ${label}`}
          onClick={onClose}
          className="relative"
        >
          <X aria-hidden="true" />
        </Button>
      </HoverCard>
    </div>
  );
}
