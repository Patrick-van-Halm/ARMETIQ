import { type FormEvent, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { CustomAction } from "./custom-actions";

export function CustomActionDialog({
  actions,
  onSave,
  onClose,
  onRestoreFocus,
}: {
  actions: CustomAction[];
  onSave: (actions: CustomAction[]) => void;
  onClose: () => void;
  onRestoreFocus: () => void;
}) {
  const id = useId();
  const [selectedId, setSelectedId] = useState("");
  const [error, setError] = useState("");
  const selected = actions.find((action) => action.id === selectedId);

  function save(next: CustomAction[]) {
    try {
      onSave(next);
    } catch {
      setError("Could not save your actions on this device.");
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const name = String(data.get("name") ?? "").trim();
    const executable = String(data.get("executable") ?? "").trim();
    if (!name || !executable) {
      setError("Enter a name and a command.");
      return;
    }
    const args = String(data.get("args") ?? "")
      .split(/\r?\n/)
      .filter((line) => line.trim());
    const action = {
      id: selected?.id ?? crypto.randomUUID(),
      name,
      executable,
      args,
    };
    save(
      selected
        ? actions.map((existing) =>
            existing.id === action.id ? action : existing,
          )
        : [...actions, action],
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] gap-3 overflow-y-auto sm:max-w-md"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onRestoreFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>Custom actions</DialogTitle>
          <DialogDescription>
            Save commands for this project and its worktrees.
          </DialogDescription>
        </DialogHeader>
        {actions.length > 0 && (
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-action`}>Action to edit</Label>
            <select
              id={`${id}-action`}
              value={selectedId}
              onChange={(event) => {
                setSelectedId(event.target.value);
                setError("");
              }}
              className="h-8 w-full rounded-lg border border-input bg-background px-2 focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value="">New action</option>
              {actions.map((action) => (
                <option key={action.id} value={action.id}>
                  {action.name}
                </option>
              ))}
            </select>
          </div>
        )}
        <form key={selectedId} className="grid gap-3" onSubmit={submit}>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-name`}>Name</Label>
            <Input
              id={`${id}-name`}
              name="name"
              placeholder="Show Git status"
              defaultValue={selected?.name}
              required
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-command`}>Command</Label>
            <Input
              id={`${id}-command`}
              name="executable"
              placeholder="git"
              defaultValue={selected?.executable}
              aria-describedby={`${id}-command-help`}
              className="font-mono"
              required
            />
            <p
              id={`${id}-command-help`}
              className="text-xs text-muted-foreground"
            >
              An executable name on PATH or a path to one, without arguments.
            </p>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-args`}>
              Arguments{" "}
              <span className="text-muted-foreground">(optional)</span>
            </Label>
            <Textarea
              id={`${id}-args`}
              name="args"
              rows={3}
              placeholder={"-C\n{CWD}\nstatus"}
              defaultValue={selected?.args.join("\n")}
              aria-describedby={`${id}-args-help`}
              className="h-24 field-sizing-fixed font-mono"
            />
            <p id={`${id}-args-help`} className="text-xs text-muted-foreground">
              One argument per line. Use <code>{"{CWD}"}</code> in the command
              or arguments for the active worktree folder. Paths with spaces
              don’t need quotes.
            </p>
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            {selected && (
              <Button
                type="button"
                variant="ghost"
                className="text-destructive sm:mr-auto"
                onClick={() =>
                  save(actions.filter((action) => action.id !== selected.id))
                }
              >
                Delete action
              </Button>
            )}
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit">
              {selected ? "Save changes" : "Add action"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
