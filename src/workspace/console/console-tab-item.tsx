import { X } from "lucide-react";
import { Tabs } from "radix-ui";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";

function focusName(input: HTMLInputElement | null) {
  input?.focus();
  input?.select();
}

export function ConsoleTabItem({
  id,
  directory,
  label,
  active,
  onRename,
  onClose,
}: {
  id: string;
  directory: string;
  label: string;
  active: boolean;
  onRename: (name: string) => void;
  onClose: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);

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
      <Tabs.Trigger
        ref={trigger}
        value={id}
        data-console-tab={id}
        hidden={editing}
        title={`${label} · ${directory}\nDouble-click or press F2 to rename; Delete to close.`}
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
        {label}
      </Tabs.Trigger>
      {editing && (
        <input
          ref={focusName}
          aria-label="Terminal tab name"
          title="Enter to save; Escape to cancel"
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
      )}
      <Button
        size="icon-xs"
        variant="ghost"
        tabIndex={-1}
        aria-label={`Close ${label}`}
        title={`Close ${label}`}
        onClick={onClose}
      >
        <X aria-hidden="true" />
      </Button>
    </div>
  );
}
