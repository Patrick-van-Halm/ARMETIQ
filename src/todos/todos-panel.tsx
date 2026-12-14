import { useEffect, useRef, useState } from "react";
import { InlineError } from "../components/ui/inline-error";
import { Input } from "../components/ui/input";
import { useToast } from "../components/ui/toast";
import type { usePiWorkspace } from "../engine/use-pi-workspace";
import { WorktreeDialog } from "../worktree/worktree-dialog";
import { IssueSync } from "./issue-sync";
import type { TodoCapture } from "./todo-capture";
import { TodoCaptureDraft } from "./todo-capture-draft";
import {
  isFinished,
  moveTodo,
  restoreRemoved,
  todoGroup,
  visibleTodos,
} from "./todo-list";
import { TodoRow } from "./todo-row";
import {
  shouldSuggestDone,
  type TodoSession,
  todoSessions,
} from "./todo-sessions";
import {
  newTodo,
  type Todo,
  updateTodos as update,
  useTodos,
} from "./todo-store";
import { TodoFilterBar, TodosHeader } from "./todos-toolbar";
import { useTodoLaunch } from "./use-todo-launch";

// Keep quick-add text while switching panes, without storing unfinished text on disk.
let quickDraft = "";

/** Right-hand todos pane: quick-add with Enter, open as a draft in a new session in one click. */
export function TodosPanel({
  pi,
  stackMember,
  focusRequest,
  capture,
  onClearCapture,
  onLaunched,
  onClose,
}: {
  pi: ReturnType<typeof usePiWorkspace>;
  stackMember: string | null;
  /** Increments when the user opens the pane, to focus quick-add. */
  focusRequest: number;
  capture: TodoCapture | null;
  onClearCapture: () => void;
  onLaunched: () => void;
  onClose: () => void;
}) {
  const todos = useTodos();
  const toast = useToast();
  const [draft, setDraft] = useState(quickDraft);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [dragId, setDragId] = useState<string>();
  const [dropId, setDropId] = useState<string>();
  const [moveNotice, setMoveNotice] = useState("");
  const quickAdd = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focusRequest) quickAdd.current?.focus();
  }, [focusRequest]);

  const { workspace } = pi.state;
  const workspaceKey = workspace
    ? JSON.stringify([workspace.mainRoot, null])
    : undefined;
  const linkedTodos = todos.filter(
    (todo) => todo.issue?.workspace === workspaceKey && todo.issue,
  );
  function localHere(todo: Todo) {
    return (
      !todo.issue &&
      (!todo.scope ||
        (todo.scope.mainRoot === workspace?.mainRoot &&
          todo.scope.root === workspace?.root))
    );
  }
  const isVisible = (todo: Todo) =>
    todo.issue ? todo.issue.workspace === workspaceKey : localHere(todo);
  const visible = todos.filter(isVisible);
  const {
    launching,
    retry,
    error,
    canLaunch,
    groupTodo,
    setGroupTodo,
    issueMember,
    launch,
    openEvidence,
    openLinkedSession,
  } = useTodoLaunch(pi, stackMember, isVisible, onLaunched);
  const openCount = visible.filter((todo) => !isFinished(todo)).length;
  const doneIds = visible
    .filter((todo) => !todo.issue && todo.done)
    .map(({ id }) => id);
  const ordered = visibleTodos(visible, filter, search);
  const sessions = todoSessions(pi.state);
  const dragged = ordered.find(({ id }) => id === dragId);

  function setQuickDraft(next: string) {
    quickDraft = next;
    setDraft(next);
  }

  function remove(removed: string[]) {
    const toastId = `todos-undo:${crypto.randomUUID()}`;
    const ids = new Set(removed);
    let before: Todo[] = [];
    update((current) => {
      before = current;
      return current.filter(({ id }) => !ids.has(id));
    });
    toast.show({
      id: toastId,
      tone: "info",
      message:
        removed.length === 1
          ? "Todo removed."
          : `${removed.length} todos removed.`,
      action: {
        label: "Undo",
        onClick: () => {
          update((current) => restoreRemoved(current, before, ids));
          toast.dismiss(toastId);
        },
      },
    });
  }

  function move(todo: Todo, target: Todo) {
    const position = ordered
      .filter((item) => todoGroup(item) === todoGroup(todo))
      .indexOf(target);
    if (position < 0 || todo.id === target.id) return;
    update((current) => moveTodo(current, todo.id, target.id));
    setMoveNotice(
      `${todo.title} moved to position ${position + 1} in its group.`,
    );
  }

  function moveStep(todo: Todo, step: number) {
    const target = ordered[ordered.indexOf(todo) + step];
    if (!target || todoGroup(target) !== todoGroup(todo)) return false;
    move(todo, target);
    return true;
  }

  function updateTodo(id: string, change: (item: Todo) => Todo) {
    update((current) =>
      current.map((item) => (item.id === id ? change(item) : item)),
    );
  }

  function linkSession(todo: Todo, session: TodoSession | undefined) {
    updateTodo(todo.id, (item) => {
      if (!session) {
        const { session: _session, ...rest } = item;
        return rest;
      }
      if (item.session?.id === session.id && item.session.root === session.root)
        return item;
      const view = pi.getSessionView(session.id);
      const since = view?.run ? view.lastUserMessageAt : Date.now();
      return { ...item, session: { ...session, since } };
    });
  }

  function clearCapture() {
    onClearCapture();
    requestAnimationFrame(() => quickAdd.current?.focus());
  }

  function addDraft(sendNow: boolean) {
    const title = draft.trim();
    if (!title) return;
    const todo = newTodo(title);
    update((current) => [todo, ...current]);
    setQuickDraft("");
    if (sendNow) void launch(todo, "session");
  }

  return (
    <aside
      aria-labelledby="todos-heading"
      className="flex min-h-0 w-[min(18rem,40%)] shrink-0 flex-col border-l border-border"
    >
      {groupTodo && (
        <WorktreeDialog
          pi={pi}
          target={undefined}
          initialMember={issueMember(groupTodo)}
          onClose={() => setGroupTodo(undefined)}
          onCreated={(root) => void launch(groupTodo, "worktree", root)}
        />
      )}
      <TodosHeader
        openCount={openCount}
        doneCount={doneIds.length}
        onClearDone={() => remove(doneIds)}
        onClose={onClose}
      />
      {capture && (workspace || capture.kind === "selection") ? (
        <div className="min-h-0 overflow-auto p-2">
          <TodoCaptureDraft
            key={JSON.stringify(capture)}
            capture={capture}
            scope={workspace ?? undefined}
            onCancel={clearCapture}
            onSave={(title, description) => {
              const todo = { ...newTodo(title), description };
              if (workspace)
                todo.scope = {
                  mainRoot: workspace.mainRoot,
                  root: workspace.root,
                };
              if (capture.kind === "selection") {
                todo.source = {
                  sessionId: capture.sessionId,
                  itemId: capture.itemId,
                };
              }
              update((current) => [todo, ...current]);
              clearCapture();
            }}
          />
        </div>
      ) : (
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
              onChange={(event) => setQuickDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                  event.preventDefault();
                  addDraft(canLaunch);
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  if (draft) setQuickDraft("");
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
              key={workspace?.root}
              workspace={workspaceKey}
              stack={Boolean(workspace?.stackName)}
              hasRemote={Boolean(
                workspace?.stackMembers?.some(
                  (member) => member.environment !== "Local",
                ),
              )}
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
          {!workspace && visible.length > 0 && (
            <p className="px-1 text-xs text-muted-foreground">
              Open a folder to send a todo to a session.
            </p>
          )}
          <TodoFilterBar
            search={search}
            filter={filter}
            onSearch={setSearch}
            onFilter={setFilter}
          />
          <p role="status" className="sr-only">
            {moveNotice}
          </p>
          {ordered.length === 0 && (
            <p className="px-1 text-xs text-muted-foreground">
              {search.trim() || filter !== "all"
                ? "No matching todos."
                : "No todos yet."}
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
                  checkout={workspace ?? undefined}
                  order={{
                    dragging: dragId === todo.id,
                    target: dropId === todo.id,
                    acceptsDrop: Boolean(
                      dragged &&
                        dragged.id !== todo.id &&
                        todoGroup(dragged) === todoGroup(todo),
                    ),
                    onStart: () => setDragId(todo.id),
                    onEnd: () => {
                      setDragId(undefined);
                      setDropId(undefined);
                    },
                    onHover: (accepts) =>
                      setDropId(accepts ? todo.id : undefined),
                    onDrop: () => {
                      setDragId(undefined);
                      setDropId(undefined);
                      if (dragged) move(dragged, todo);
                    },
                    onStep: (step) => moveStep(todo, step),
                  }}
                  sessions={sessions}
                  canOpenLinked={
                    canLaunch &&
                    (!todo.session ||
                      todo.session.mainRoot === workspace?.mainRoot)
                  }
                  suggestDone={Boolean(
                    !isFinished(todo) &&
                      todo.session &&
                      shouldSuggestDone(
                        todo.session,
                        pi.getSessionView(todo.session.id),
                      ),
                  )}
                  onLinkSession={(session) => linkSession(todo, session)}
                  onOpenSession={(session) => void openLinkedSession(session)}
                  onPin={() =>
                    updateTodo(todo.id, (item) => ({
                      ...item,
                      pinned: !item.pinned,
                    }))
                  }
                  onToggleDone={(done) =>
                    updateTodo(todo.id, (item) => ({ ...item, done }))
                  }
                  onOpenEvidence={(session) => void openEvidence(session)}
                  onRecordValidation={(validation) =>
                    update((current) =>
                      current.map((item) =>
                        item.id === todo.id &&
                        item.validationSession?.sessionId ===
                          validation.session.sessionId
                          ? { ...item, validation }
                          : item,
                      ),
                    )
                  }
                  onSave={(title, description) =>
                    updateTodo(todo.id, (item) => ({
                      ...item,
                      title,
                      description,
                    }))
                  }
                  onRemove={() => remove([todo.id])}
                  onLaunch={(kind) => void launch(todo, kind)}
                />
              ))}
            </ul>
          )}
        </div>
      )}
    </aside>
  );
}
