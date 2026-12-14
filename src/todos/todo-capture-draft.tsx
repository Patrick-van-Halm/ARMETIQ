import { type KeyboardEvent, useId, useState } from "react";
import { HoverCard } from "@/components/ui/hover-card";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import { displayPath } from "../display-path";
import {
  captureReference,
  type TodoCapture,
  type TodoScope,
} from "./todo-capture";

type Draft = { title: string; criterion: string };
// The capture object lives in App. Keeping edits weakly keyed avoids writing private
// selection text or unfinished input to disk and discards it when App drops the capture.
const drafts = new WeakMap<TodoCapture, Draft>();

function focusTitle(input: HTMLInputElement | null) {
  input?.focus();
  input?.select();
}

export function TodoCaptureDraft({
  capture,
  scope,
  onSave,
  onCancel,
}: {
  capture: TodoCapture;
  scope: TodoScope | undefined;
  onSave: (title: string, description: string) => void;
  onCancel: () => void;
}) {
  const selected = capture.kind === "selection";
  const suggested = selected
    ? capture.text.trim().split(/\r?\n/, 1)[0]
    : capture.kind === "page"
      ? capture.title
      : capture.path.split(/[\\/]/).at(-1);
  const [{ title, criterion }, setDraft] = useState(
    () =>
      drafts.get(capture) ?? {
        title: suggested?.trim().slice(0, 160) ?? "",
        criterion: "",
      },
  );
  function updateDraft(draft: Draft) {
    drafts.set(capture, draft);
    setDraft(draft);
  }
  const canSave = Boolean(title.trim() && (selected || criterion.trim()));
  const reference = captureReference(capture);
  const unsaved = capture.kind === "file" && capture.unsaved;
  const formId = useId();
  function handleKey(
    event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
  ) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  }
  return (
    <form
      aria-label="Save source to TODO"
      className="grid gap-2 rounded-lg border border-border bg-card p-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!canSave) return;
        drafts.delete(capture);
        const source =
          capture.kind === "page" && capture.title
            ? `${capture.title}\n${reference}`
            : reference;
        onSave(
          title.trim(),
          [
            `Source: ${source}${unsaved ? " (lines selected in an unsaved edit)" : ""}`,
            selected ? capture.text.trim() : "",
            criterion.trim() ? `Acceptance criterion: ${criterion.trim()}` : "",
          ]
            .filter(Boolean)
            .join("\n\n"),
        );
      }}
    >
      <div className="min-w-0 space-y-0.5 text-xs break-all">
        <h3 className="text-sm font-semibold">Save to TODO</h3>
        {scope && scope.mainRoot !== scope.root && (
          <p>
            <span className="text-muted-foreground">Workspace:</span>{" "}
            {displayPath(scope.mainRoot)}
          </p>
        )}
        {scope && (
          <p>
            <span className="text-muted-foreground">Checkout:</span>{" "}
            {displayPath(scope.root)}
          </p>
        )}
        <p>
          <span className="text-muted-foreground">Source:</span>{" "}
          {capture.kind === "page" && capture.title && (
            <>
              {capture.title}
              <br />
            </>
          )}
          {reference}
        </p>
        <p className="break-normal text-muted-foreground">
          {selected
            ? "The selected text and its source will be saved here. Nothing is sent."
            : capture.kind === "page"
              ? "Only the page title and URL are included. Nothing is sent."
              : "Only the file and line numbers are included. Nothing is sent."}
          {unsaved && " Line numbers are from the unsaved edit."}
        </p>
      </div>
      {selected && (
        <p className="max-h-28 overflow-auto rounded-md border border-border p-2 text-xs break-words whitespace-pre-wrap">
          {capture.text.trim()}
        </p>
      )}
      <label htmlFor={`${formId}-title`} className="grid gap-1 text-xs">
        TODO title
        <Input
          id={`${formId}-title`}
          ref={focusTitle}
          onKeyDown={handleKey}
          required
          maxLength={160}
          value={title}
          onChange={(event) =>
            updateDraft({ title: event.target.value, criterion })
          }
        />
      </label>
      <label htmlFor={`${formId}-criterion`} className="grid gap-1 text-xs">
        {selected ? "Acceptance criterion (optional)" : "Acceptance criterion"}
        <Textarea
          id={`${formId}-criterion`}
          required={!selected}
          rows={2}
          onKeyDown={handleKey}
          placeholder="What should be true when this is done?"
          value={criterion}
          onChange={(event) =>
            updateDraft({ title, criterion: event.target.value })
          }
        />
      </label>
      <div className="flex flex-wrap justify-end gap-1">
        <Button type="button" size="xs" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <HoverCard content="Save TODO (Ctrl+Enter)" align="end">
          <Button
            type="submit"
            size="xs"
            aria-keyshortcuts="Control+Enter"
            disabled={!canSave}
          >
            Save TODO
          </Button>
        </HoverCard>
      </div>
    </form>
  );
}
