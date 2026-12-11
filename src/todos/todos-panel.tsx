import { ListChecks, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { HoverCard } from "@/components/ui/hover-card";
import { RevealLabel } from "@/components/ui/reveal-label";
import { Button } from "../components/ui/button";
import { InlineError } from "../components/ui/inline-error";
import { Input } from "../components/ui/input";
import { canChangeSession } from "../engine/pi-workspace-state";
import type { usePiWorkspace } from "../engine/use-pi-workspace";
import { branchPrefix } from "../worktree/worktree-settings";
import { IssueSync } from "./issue-sync";
import { type LaunchKind, TodoRow } from "./todo-row";
import {
  newTodo,
  readTodos,
  type Todo,
  todoPrompt,
  writeTodos,
} from "./todo-store";

/** Right-hand todos pane: quick-add with Enter, open as a draft in a new session in one click. */
export function TodosPanel({
  pi,
  focusRequest,
  onLaunched,
  onClose,
}: {
  pi: ReturnType<typeof usePiWorkspace>;
  /** Increments when the user opens the pane, to focus quick-add. */
  focusRequest: number;
  onLaunched: () => void;
  onClose: () => void;
}) {
  const [todos, setTodos] = useState(readTodos);
  const [draft, setDraft] = useState("");
  const [launching, setLaunching] = useState<"session" | "worktree" | null>(
    null,
  );
  const [retry, setRetry] = useState<{
    id: string;
    mainRoot: string;
    root: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const quickAdd = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focusRequest) quickAdd.current?.focus();
  }, [focusRequest]);

  const { workspace } = pi.state;
  const canLaunch = Boolean(
    workspace && canChangeSession(pi.state) && !launching,
  );
  const workspaceKey = workspace
    ? JSON.stringify([workspace.mainRoot, workspace.stackName])
    : undefined;
  const linkedTodos = todos.filter(
    (todo) => todo.issue?.workspace === workspaceKey && todo.issue,
  );
  const localTodos = todos.filter((todo) => !todo.issue);
  const visible = [...localTodos, ...linkedTodos];
  const finished = (todo: Todo) => todo.done || todo.issue?.state === "closed";
  const openCount = visible.filter((todo) => !finished(todo)).length;
  const doneCount = localTodos.filter((todo) => todo.done).length;
  const ordered = [
    ...visible.filter((todo) => !finished(todo)),
    ...visible.filter(finished),
  ];

  function update(change: (current: Todo[]) => Todo[]) {
    setTodos((current) => {
      const next = change(current);
      writeTodos(next);
      return next;
    });
  }

  async function launch(todo: Todo, kind: LaunchKind) {
    if (
      !workspace ||
      !canLaunch ||
      (todo.issue && todo.issue.workspace !== workspaceKey)
    )
      return;
    const worktree = kind === "worktree";
    setError(null);
    setLaunching(worktree ? "worktree" : "session");
    let root = workspace.mainRoot;
    try {
      if (worktree) {
        if (retry?.id === todo.id && retry.mainRoot === root) root = retry.root;
        else {
          const result = await pi.saveWorktree({
            name: "",
            branch: "",
            prefix: branchPrefix(),
          });
          if (!result.root) {
            setError(result.error ?? "Could not create the worktree.");
            return;
          }
          setRetry({ id: todo.id, mainRoot: root, root: result.root });
          root = result.root;
        }
      }
      // Fill a new session's composer so the user can edit, pick a model and send.
      if (!(await pi.newSession(root))) {
        setError(
          worktree
            ? "Worktree created, but the session did not start. Try again."
            : "Could not start a session. Try again.",
        );
        return;
      }
      setRetry(null);
      pi.setDraft(todoPrompt(todo, kind === "validate"));
      requestAnimationFrame(() => document.getElementById("prompt")?.focus());
      onLaunched();
    } finally {
      setLaunching(null);
    }
  }

  function addDraft(sendNow: boolean) {
    const title = draft.trim();
    if (!title) return;
    const todo = newTodo(title);
    update((current) => [todo, ...current]);
    setDraft("");
    if (sendNow) void launch(todo, "session");
  }

  return (
    <aside
      aria-labelledby="todos-heading"
      className="flex min-h-0 w-[min(18rem,40%)] shrink-0 flex-col border-l border-border"
    >
      <div className="flex h-12 shrink-0 items-center gap-1 border-b border-border pr-2 pl-4">
        <h2
          id="todos-heading"
          className="min-w-0 flex-1 truncate text-sm font-semibold"
        >
          Todos
          {openCount > 0 && (
            <span className="ml-1.5 font-normal text-muted-foreground tabular-nums">
              {openCount}
            </span>
          )}
        </h2>
        {doneCount > 0 && (
          <HoverCard content={"Remove finished todos"} align="end">
            <Button
              variant="ghost"
              size="xs"
              onClick={() =>
                update((current) => current.filter((t) => t.issue || !t.done))
              }
            >
              <ListChecks aria-hidden="true" /> Clear done
            </Button>
          </HoverCard>
        )}
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Close todos"
          aria-keyshortcuts="Control+T"
          className="group/reveal relative hover:z-10 focus-visible:z-10"
          onClick={onClose}
        >
          <RevealLabel className="pr-9">
            Close{" "}
            <span className="font-normal text-muted-foreground">Ctrl+T</span>
          </RevealLabel>
          <X aria-hidden="true" className="relative" />
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-1 p-2">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            addDraft(false);
          }}
        >
          <Input
            ref={quickAdd}
            aria-label="New todo"
            aria-keyshortcuts="Enter Control+Enter"
            placeholder="Add a todo…"
            maxLength={160}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                event.preventDefault();
                addDraft(canLaunch);
              } else if (event.key === "Escape") {
                event.preventDefault();
                if (draft) setDraft("");
                else event.currentTarget.blur();
              }
            }}
            className="h-8 text-sm"
          />
        </form>
        {draft.trim() && (
          <p className="px-1 text-[0.7rem] text-muted-foreground">
            Enter to save
            {canLaunch && " · Ctrl+Enter to open in a new session"}
          </p>
        )}
        {workspaceKey && (
          <IssueSync
            key={workspaceKey}
            workspace={workspaceKey}
            stack={Boolean(workspace?.stackName)}
            todos={linkedTodos}
            update={update}
          />
        )}
        {launching && (
          <p role="status" className="px-1 text-xs text-muted-foreground">
            {launching === "worktree"
              ? "Preparing worktree session…"
              : "Starting session…"}
          </p>
        )}
        {error && <InlineError compact message={error} />}
        {!workspace && todos.length > 0 && (
          <p className="px-1 text-xs text-muted-foreground">
            Open a folder to send a todo to a session.
          </p>
        )}
        {ordered.length > 0 && (
          <ul className="-mx-1 min-h-0 overflow-auto px-1">
            {ordered.map((todo) => (
              <TodoRow
                key={todo.id}
                todo={todo}
                disabled={Boolean(launching)}
                canLaunch={canLaunch}
                retrying={retry?.id === todo.id}
                onSave={(next) =>
                  update((current) =>
                    current.map((item) =>
                      item.id === next.id
                        ? item.issue
                          ? { ...item, done: next.done }
                          : next
                        : item,
                    ),
                  )
                }
                onRemove={() =>
                  update((current) =>
                    current.filter(({ id }) => id !== todo.id),
                  )
                }
                onLaunch={(kind) => void launch(todo, kind)}
              />
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}
