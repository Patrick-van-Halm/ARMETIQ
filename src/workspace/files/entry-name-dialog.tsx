import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

type Item = { path: string; name: string; dir: boolean };
export type Naming = {
  kind: "new-file" | "new-folder" | "rename";
  item: Item;
};

const TITLES = {
  "new-file": "New file",
  "new-folder": "New folder",
  rename: "Rename",
} as const;

function problem(name: string) {
  if (/[\\/]/.test(name)) return "Names can't contain slashes.";
  if (name === "." || name === "..") return "Choose a different name.";
  return undefined;
}

/** Asks for the name of a new file or folder, or the new name of an entry. */
export function EntryNameDialog({
  naming,
  onCancel,
  onSubmit,
  onCloseAutoFocus,
}: {
  naming: Naming | undefined;
  onCancel: () => void;
  onSubmit: (naming: Naming, name: string) => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  return (
    <Dialog
      open={Boolean(naming)}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <DialogContent
        showCloseButton={false}
        // The form focuses its input itself; Radix would select the whole name.
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        {naming && (
          <NameForm
            key={`${naming.kind}:${naming.item.path}`}
            naming={naming}
            onSubmit={onSubmit}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function NameForm({
  naming,
  onSubmit,
}: {
  naming: Naming;
  onSubmit: (naming: Naming, name: string) => void;
}) {
  const { kind, item } = naming;
  const [name, setName] = useState(kind === "rename" ? item.name : "");
  const trimmed = name.trim();
  const issue = problem(trimmed);
  const unchanged = kind === "rename" && trimmed === item.name;
  const input = useRef<HTMLInputElement>(null);
  // Select the name without its extension, as file managers do.
  useEffect(() => {
    const field = input.current;
    if (!field) return;
    field.focus();
    const dot = field.value.lastIndexOf(".");
    field.setSelectionRange(0, dot > 0 && !item.dir ? dot : field.value.length);
  }, [item.dir]);
  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (trimmed && !issue && !unchanged) onSubmit(naming, trimmed);
      }}
    >
      <DialogHeader>
        <DialogTitle>{TITLES[kind]}</DialogTitle>
        <DialogDescription className="break-all">
          {kind === "rename"
            ? `Choose a new name for ${item.path}.`
            : `Create it in ${item.path || "the workspace root"}.`}
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-1.5">
        <Input
          ref={input}
          aria-label={kind === "new-folder" ? "Folder name" : "File name"}
          aria-invalid={Boolean(issue)}
          aria-describedby={issue ? "entry-name-problem" : undefined}
          placeholder={kind === "new-folder" ? "folder-name" : "file-name.ts"}
          value={name}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => setName(event.currentTarget.value)}
        />
        {issue && (
          <p id="entry-name-problem" className="text-xs text-destructive">
            {issue}
          </p>
        )}
      </div>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            Cancel
          </Button>
        </DialogClose>
        <Button
          type="submit"
          disabled={!trimmed || Boolean(issue) || unchanged}
        >
          {kind === "rename" ? "Rename" : "Create"}
        </Button>
      </DialogFooter>
    </form>
  );
}
