import {
  ClipboardCheck,
  Ellipsis,
  GitBranch,
  GripVertical,
  Link2,
  Pin,
  Send,
  Trash2,
} from "lucide-react";
import { type KeyboardEvent, useState } from "react";
import { HoverCard } from "@/components/ui/hover-card";
import { isWebHref, openWebLink } from "../browser/web-links";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import { providerName } from "./issue-tracker";
import type { IssueValidation, ValidationSession } from "./issue-validation";
import { IssueValidationDetails } from "./issue-validation-details";
import type { TodoScope } from "./todo-capture";
import { TodoRowSessions } from "./todo-row-sessions";
import type { TodoSession } from "./todo-sessions";
import type { Todo } from "./todo-store";

export type LaunchKind = "session" | "worktree" | "validate";

type EditDraft = Pick<Todo, "title" | "description">;
const drafts = new Map<string, EditDraft>();

type OrderControl = {
  dragging: boolean;
  target: boolean;
  acceptsDrop: boolean;
  onStart: () => void;
  onEnd: () => void;
  onHover: (accepts: boolean) => void;
  onDrop: () => void;
  onStep: (step: number) => boolean;
};

function focusField(input: HTMLInputElement | null) {
  input?.focus();
}

export function TodoRow({
  todo,
  disabled,
  canLaunch,
  retrying,
  checkout,
  order,
  sessions,
  canOpenLinked,
  suggestDone,
  onLinkSession,
  onOpenSession,
  onPin,
  onToggleDone,
  onOpenEvidence,
  onRecordValidation,
  onSave,
  onRemove,
  onLaunch,
}: {
  todo: Todo;
  disabled: boolean;
  canLaunch: boolean;
  retrying: boolean;
  checkout: (TodoScope & { branch: string | null }) | undefined;
  order: OrderControl;
  sessions: TodoSession[];
  canOpenLinked: boolean;
  suggestDone: boolean;
  onLinkSession: (session: TodoSession | undefined) => void;
  onOpenSession: (session: TodoSession) => void;
  onPin: () => void;
  onToggleDone: (done: boolean) => void;
  onOpenEvidence: (session: ValidationSession) => void;
  onRecordValidation: (result: IssueValidation) => void;
  onSave: (title: string, description: string) => void;
  onRemove: () => void;
  onLaunch: (kind: LaunchKind) => void;
}) {
  const [draft, setDraft] = useState(() => drafts.get(todo.id));
  const [pickingSession, setPickingSession] = useState(false);
  const { issue } = todo;

  function edit(next: EditDraft | undefined) {
    if (next) drafts.set(todo.id, next);
    else drafts.delete(todo.id);
    setDraft(next);
  }

  if (draft) {
    const editorKeys = (
      event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
    ) => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        edit(undefined);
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
            onSave(title, draft.description.trim());
            edit(undefined);
          }}
        >
          <Input
            ref={focusField}
            aria-label="Todo title"
            value={draft.title}
            maxLength={160}
            required
            onKeyDown={editorKeys}
            onChange={(event) => edit({ ...draft, title: event.target.value })}
          />
          <Textarea
            aria-label="Details (Markdown)"
            placeholder="Details, links or a checklist (Markdown)…"
            rows={3}
            value={draft.description}
            onKeyDown={editorKeys}
            onChange={(event) =>
              edit({ ...draft, description: event.target.value })
            }
            className="min-h-16 text-xs"
          />
          <div className="flex justify-end gap-1">
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => edit(undefined)}
            >
              Cancel
            </Button>
            <HoverCard content="Save (Ctrl+Enter)" align="end">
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
    // aislop-ignore-next-line jsx-a11y/no-noninteractive-element-interactions -- the list item is only a drop target; the focusable grip provides keyboard reordering
    <li
      className={`rounded-md hover:bg-accent/60 focus-within:bg-accent/60 ${order.dragging ? "opacity-50" : ""} ${order.target ? "ring-1 ring-inset ring-ring" : ""}`}
      onDragOver={(event) => {
        order.onHover(order.acceptsDrop);
        if (!order.acceptsDrop) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
      }}
      onDrop={(event) => {
        if (!order.acceptsDrop) return;
        event.preventDefault();
        order.onDrop();
      }}
    >
      <div className="group/todo relative flex min-h-8 items-start gap-1 px-1 py-1">
        <HoverCard content="Drag to reorder · Alt+↑/↓ on the handle">
          <Button
            size="icon-xs"
            variant="ghost"
            disabled={disabled}
            draggable={!disabled}
            className="cursor-grab text-muted-foreground active:cursor-grabbing"
            aria-label={`Reorder ${todo.title}`}
            aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
            onDragStart={(event) => {
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData("application/x-armetiq-todo", "move");
              order.onStart();
            }}
            onDragEnd={order.onEnd}
            onKeyDown={(event) => {
              if (
                !event.altKey ||
                (event.key !== "ArrowUp" && event.key !== "ArrowDown")
              )
                return;
              event.preventDefault();
              const handle = event.currentTarget;
              if (order.onStep(event.key === "ArrowUp" ? -1 : 1)) {
                requestAnimationFrame(() => handle.focus());
              }
            }}
          >
            <GripVertical aria-hidden="true" />
          </Button>
        </HoverCard>
        <Checkbox
          className="mt-1"
          checked={todo.done}
          disabled={disabled}
          aria-label={`Mark ${todo.title} ${todo.done ? "open" : "done"}`}
          onCheckedChange={(done) => onToggleDone(done === true)}
        />
        <HoverCard
          content={`${todo.title}${todo.description ? `\n\n${todo.description}` : ""}\n\n${issue ? "Open issue" : "Click to edit"}`}
        >
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              if (!issue)
                edit({ title: todo.title, description: todo.description });
              else if (isWebHref(issue.url)) openWebLink(issue.url);
            }}
            className={`min-w-0 flex-1 cursor-pointer rounded-sm py-0.5 pl-1 text-left text-sm focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default ${issue ? "pr-14" : "pr-7"}`}
          >
            <span
              className={`flex min-w-0 items-center gap-1 ${todo.done ? "text-muted-foreground line-through" : ""}`}
            >
              {todo.pinned && (
                <Pin
                  aria-label="Pinned"
                  className="size-3 shrink-0 text-muted-foreground"
                />
              )}
              <span className="truncate">{todo.title}</span>
            </span>
            {issue ? (
              <HoverCard
                content={`${providerName[issue.source.provider]} #${issue.number} · ${issue.state === "open" ? "Open" : "Closed"}\nLast synced: ${new Date(issue.checkedAt).toLocaleString()}`}
              >
                <span className="w-fit text-xs text-muted-foreground">
                  #{issue.number}
                  {issue.state === "open" ? "" : " · Closed"}
                </span>
              </HoverCard>
            ) : (
              todo.description && (
                <span className="block truncate text-xs text-muted-foreground">
                  {todo.description}
                </span>
              )
            )}
          </button>
        </HoverCard>
        <div
          className={`absolute inset-y-0 right-1 flex items-center rounded-md pl-1 group-focus-within/todo:bg-[color-mix(in_oklch,var(--accent)_60%,var(--background))] group-hover/todo:bg-[color-mix(in_oklch,var(--accent)_60%,var(--background))] ${retrying ? "bg-background" : ""}`}
        >
          <HoverCard content={"Open in new session"} align="end">
            <Button
              size="icon-sm"
              variant="ghost"
              className={`hidden group-focus-within/todo:inline-flex group-hover/todo:inline-flex`}
              disabled={!canLaunch}
              aria-label={`Open ${todo.title} in a new session`}
              onClick={() => onLaunch("session")}
            >
              <Send aria-hidden="true" />
            </Button>
          </HoverCard>
          {issue && (
            <HoverCard content={"Validate"} align="end">
              <Button
                size="icon-sm"
                variant="ghost"
                disabled={!canLaunch}
                aria-label={`Validate issue #${issue.number}: ${todo.title}`}
                onClick={() => onLaunch("validate")}
              >
                <ClipboardCheck aria-hidden="true" />
              </Button>
            </HoverCard>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                size="icon-sm"
                variant="ghost"
                disabled={disabled}
                aria-label={`More actions for ${todo.title}`}
              >
                <Ellipsis aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-max max-w-60">
              <DropdownMenuItem onSelect={onPin}>
                <Pin aria-hidden="true" />
                {todo.pinned ? "Unpin" : "Pin to top"}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={sessions.length === 0}
                onSelect={() => setPickingSession(true)}
              >
                <Link2 aria-hidden="true" />
                {todo.session
                  ? "Change linked session…"
                  : "Link existing session…"}
              </DropdownMenuItem>
              {todo.session && (
                <DropdownMenuItem onSelect={() => onLinkSession(undefined)}>
                  Unlink session
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                disabled={!canLaunch}
                onSelect={() => onLaunch("worktree")}
              >
                <GitBranch aria-hidden="true" />
                {retrying ? "Retry worktree session" : "Open in new worktree"}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={onRemove}>
                <Trash2 aria-hidden="true" /> Remove todo
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <TodoRowSessions
        todo={todo}
        sessions={sessions}
        picking={pickingSession}
        canOpen={canOpenLinked}
        suggestDone={suggestDone}
        onCancel={() => setPickingSession(false)}
        onLink={(session) => {
          onLinkSession(session);
          setPickingSession(false);
        }}
        onOpen={onOpenSession}
        onDone={() => onToggleDone(true)}
      />
      {issue && (
        <IssueValidationDetails
          issue={issue}
          checkout={checkout}
          session={todo.validationSession}
          result={todo.validation}
          canLaunch={canLaunch}
          onOpen={onOpenEvidence}
          onRecord={onRecordValidation}
        />
      )}
    </li>
  );
}
