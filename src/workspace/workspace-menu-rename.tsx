import { useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "../components/ui/button";
import { InlineError } from "../components/ui/inline-error";
import { Input } from "../components/ui/input";

export function WorkspaceMenuRename({
  initialName,
  busy,
  error,
  onSave,
  onCancel,
}: {
  initialName: string;
  busy: boolean;
  error: string | null;
  onSave: (name: string) => void;
  onCancel: () => void;
}) {
  const field = useId();
  const hint = useId();
  const input = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(initialName);
  const trimmed = name.trim();
  const canSave = !busy && trimmed.length > 0 && trimmed !== initialName;

  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
    input.current?.select();
  }, []);

  return (
    <form
      className="space-y-3 overflow-auto p-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSave) onSave(trimmed);
      }}
    >
      <div className="space-y-1">
        <label htmlFor={field} className="text-sm font-medium">
          Rename stack
        </label>
        <Input
          id={field}
          ref={input}
          value={name}
          readOnly={busy}
          aria-describedby={hint}
          onChange={(event) => setName(event.target.value)}
        />
        <p id={hint} className="text-xs text-muted-foreground">
          Only the display name changes. Your repositories, worktree groups and
          sessions stay the same.
        </p>
      </div>
      {error && <InlineError compact message={error} />}
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </Button>
        <Button type="submit" disabled={!canSave}>
          {busy ? "Renaming…" : "Rename"}
        </Button>
      </div>
    </form>
  );
}
