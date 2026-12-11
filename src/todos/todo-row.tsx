import { ClipboardCheck, GitBranch, Send, Trash2 } from "lucide-react";
import { type KeyboardEvent, useState } from "react";
import { HoverCard } from "@/components/ui/hover-card";
import { isWebHref, openWebLink } from "../browser/web-links";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import { Input } from "../components/ui/input";
import { RevealLabel } from "../components/ui/reveal-label";
import { Textarea } from "../components/ui/textarea";
import { providerName } from "./issue-tracker";
import type { Todo } from "./todo-store";

export type LaunchKind = "session" | "worktree" | "validate";

const revealButton = "group/reveal relative hover:z-10 focus-visible:z-10";

function focusField(input: HTMLInputElement | null) {
  input?.focus();
}

export function TodoRow({
  todo,
  disabled,
  canLaunch,
  retrying,
  onSave,
  onRemove,
  onLaunch,
}: {
  todo: Todo;
  disabled: boolean;
  canLaunch: boolean;
  retrying: boolean;
  onSave: (todo: Todo) => void;
  onRemove: () => void;
  onLaunch: (kind: LaunchKind) => void;
}) {
  const [draft, setDraft] = useState<Todo | null>(null);
  const { issue } = todo;

  if (draft) {
    const editorKeys = (
      event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
    ) => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setDraft(null);
      } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        event.currentTarget.form?.requestSubmit();
      }
    };
    return (
      <li className="py-1">
        <form
          className="grid gap-1.5 rounded-md border border-border bg-card p-2"
          onSubmit={(event) => {
            event.preventDefault();
            const title = draft.title.trim();
            if (!title) return;
            onSave({ ...draft, title, description: draft.description.trim() });
            setDraft(null);
          }}
        >
          <Input
            ref={focusField}
            aria-label="Todo title"
            value={draft.title}
            maxLength={160}
            required
            onKeyDown={editorKeys}
            onChange={(event) =>
              setDraft({ ...draft, title: event.target.value })
            }
          />
          <Textarea
            aria-label="Details (Markdown)"
            placeholder="Details, links or a checklist (Markdown)…"
            rows={3}
            value={draft.description}
            onKeyDown={editorKeys}
            onChange={(event) =>
              setDraft({ ...draft, description: event.target.value })
            }
            className="min-h-16 text-xs"
          />
          <div className="flex justify-end gap-1">
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => setDraft(null)}
            >
              Cancel
            </Button>
            <HoverCard content={"Save (Ctrl+Enter)"} align="end">
              <Button
                type="submit"
                size="xs"
                disabled={!draft.title.trim()}
                aria-keyshortcuts="Control+Enter"
              >
                Save
              </Button>
            </HoverCard>
          </div>
        </form>
      </li>
    );
  }

  return (
    <li className="group/todo relative flex min-h-8 items-start gap-2 rounded-md px-2 py-1 hover:bg-accent/60 focus-within:bg-accent/60">
      <Checkbox
        className="mt-1"
        checked={todo.done}
        disabled={disabled}
        aria-label={`Mark ${todo.title} ${todo.done ? "open" : "done"}`}
        onCheckedChange={(done) => onSave({ ...todo, done: done === true })}
      />
      <HoverCard
        content={`${todo.title}${todo.description ? `\n\n${todo.description}` : ""}\n\n${issue ? `Open issue\nLast checked ${new Date(issue.checkedAt).toLocaleString()}` : "Click to edit"}`}
      >
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            if (!issue) setDraft(todo);
            else if (isWebHref(issue.url)) openWebLink(issue.url);
          }}
          className={`min-w-0 flex-1 cursor-pointer rounded-sm py-0.5 text-left text-sm disabled:cursor-default ${issue ? "pr-7" : ""}`}
        >
          <span
            className={`block truncate ${todo.done ? "text-muted-foreground line-through" : ""}`}
          >
            {todo.title}
          </span>
          {issue ? (
            <span className="flex items-center gap-1 text-xs text-muted-foreground">
              <span className="shrink-0">
                {issue.state === "open" ? "Open" : "Closed"}
              </span>
              <span className="min-w-0 truncate">
                · {providerName[issue.source.provider]} #{issue.number}
              </span>
            </span>
          ) : (
            todo.description && (
              <span className="block truncate text-xs text-muted-foreground">
                {todo.description}
              </span>
            )
          )}
        </button>
      </HoverCard>
      {/* Floats over the end of the title, so hidden actions take no space and
          showing them never reflows the row. The fill matches the row's hover tint. */}
      <div
        className={`absolute inset-y-0 right-2 flex items-center rounded-md pl-1 group-focus-within/todo:bg-[color-mix(in_oklch,var(--accent)_60%,var(--background))] group-hover/todo:bg-[color-mix(in_oklch,var(--accent)_60%,var(--background))] ${retrying ? "bg-background" : ""}`}
      >
        <div
          className={`items-center group-focus-within/todo:flex group-hover/todo:flex ${retrying ? "flex" : "hidden"}`}
        >
          <Button
            size="icon-sm"
            variant="ghost"
            className={revealButton}
            disabled={disabled}
            aria-label={`Remove ${todo.title}`}
            onClick={onRemove}
          >
            <RevealLabel className="pr-9">Remove</RevealLabel>
            <Trash2 aria-hidden="true" className="relative" />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            className={revealButton}
            disabled={!canLaunch}
            aria-label={`Open ${todo.title} in a new session`}
            onClick={() => onLaunch("session")}
          >
            <RevealLabel className="pr-9">Open in new session</RevealLabel>
            <Send aria-hidden="true" className="relative" />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            className={revealButton}
            disabled={!canLaunch}
            aria-label={`${retrying ? "Retry opening" : "Open"} ${todo.title} in a new worktree`}
            onClick={() => onLaunch("worktree")}
          >
            <RevealLabel className="pr-9">
              {retrying ? "Retry worktree session" : "Open in new worktree"}
            </RevealLabel>
            <GitBranch aria-hidden="true" className="relative" />
          </Button>
        </div>
        {issue && (
          <Button
            size="icon-sm"
            variant="ghost"
            className={revealButton}
            disabled={!canLaunch}
            aria-label={`Validate issue #${issue.number}: ${todo.title}`}
            onClick={() => onLaunch("validate")}
          >
            <RevealLabel className="pr-9">Validate</RevealLabel>
            <ClipboardCheck aria-hidden="true" className="relative" />
          </Button>
        )}
      </div>
    </li>
  );
}
