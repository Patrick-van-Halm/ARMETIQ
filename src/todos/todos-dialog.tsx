import { GitBranch, ListTodo, Pencil, Plus, Send, Trash2 } from "lucide-react";
import { type KeyboardEvent, useState } from "react";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "../components/ui/dialog";
import { InlineError } from "../components/ui/inline-error";
import { Input } from "../components/ui/input";
import { Kbd } from "../components/ui/kbd";
import { Label } from "../components/ui/label";
import { Textarea } from "../components/ui/textarea";
import { Markdown } from "../conversation/lazy-markdown";
import { canChangeSession } from "../engine/pi-workspace-state";
import type { usePiWorkspace } from "../engine/use-pi-workspace";
import { desktopPreferences } from "../settings/desktop-preferences";
import { branchPrefix } from "../worktree/worktree-settings";

const todosKey = "armetiq:todos:v1";
type Todo = { id: string; title: string; description: string; done: boolean };

function isTodo(value: unknown): value is Todo {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    typeof value.id === "string" &&
    "title" in value &&
    typeof value.title === "string" &&
    "description" in value &&
    typeof value.description === "string" &&
    "done" in value &&
    typeof value.done === "boolean"
  );
}

function readTodos(): Todo[] {
  try {
    const value: unknown = JSON.parse(
      desktopPreferences.read(todosKey) ?? "[]",
    );
    return Array.isArray(value) ? value.filter(isTodo) : [];
  } catch {
    return [];
  }
}

function emptyTodo(): Todo {
  return { id: crypto.randomUUID(), title: "", description: "", done: false };
}

function focusTitle(input: HTMLInputElement | null) {
  input?.focus();
}

function submitOnShortcut(
  event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
) {
  if (
    event.key === "Enter" &&
    (event.ctrlKey || event.metaKey) &&
    !event.nativeEvent.isComposing
  ) {
    event.preventDefault();
    event.currentTarget.form?.requestSubmit();
  }
}

export function TodosDialog({
  pi,
  onClose,
  onLaunched,
}: {
  pi: ReturnType<typeof usePiWorkspace>;
  onClose: () => void;
  onLaunched: () => void;
}) {
  const [todos, setTodos] = useState(readTodos);
  const [editor, setEditor] = useState<Todo | null>(null);
  const [launching, setLaunching] = useState<"session" | "worktree" | null>(
    null,
  );
  const [retry, setRetry] = useState<{
    id: string;
    mainRoot: string;
    root: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { workspace } = pi.state;
  const canLaunch = Boolean(
    workspace && canChangeSession(pi.state) && !launching,
  );
  const doneCount = todos.filter((todo) => todo.done).length;
  const editing = editor && todos.some(({ id }) => id === editor.id);

  function save(next: Todo[]) {
    desktopPreferences.write(todosKey, JSON.stringify(next));
    setTodos(next);
  }

  async function launch(todo: Todo, worktree: boolean) {
    if (!workspace || !canLaunch) return;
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
      const prompt = todo.description
        ? `# ${todo.title}\n\n${todo.description}`
        : todo.title;
      const failure = await pi.startSessionWithPrompt(root, prompt);
      if (failure) {
        setError(
          worktree
            ? `Worktree created, but the session did not start. ${failure}`
            : failure,
        );
        return;
      }
      onLaunched();
    } finally {
      setLaunching(null);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !launching) onClose();
      }}
    >
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto p-5 sm:max-w-xl"
        showCloseButton={!launching}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          document.getElementById("todos-button")?.focus();
        }}
      >
        <header className="space-y-1 pr-8">
          <DialogTitle className="flex items-center gap-2 text-lg font-semibold">
            <ListTodo aria-hidden="true" className="size-5 text-primary" />
            Todos
          </DialogTitle>
          <DialogDescription className="text-muted-foreground">
            Save ideas in Markdown and send them to a new session when you’re
            ready.
          </DialogDescription>
        </header>

        {editor ? (
          <form
            className="grid gap-3 rounded-lg border border-border bg-card p-4"
            onSubmit={(event) => {
              event.preventDefault();
              const title = editor.title.trim();
              if (!title) return;
              const todo = {
                ...editor,
                title,
                description: editor.description.trim(),
              };
              save(
                editing
                  ? todos.map((item) => (item.id === todo.id ? todo : item))
                  : [todo, ...todos],
              );
              setEditor(null);
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor="todo-title">Title</Label>
              <Input
                id="todo-title"
                ref={focusTitle}
                onKeyDown={submitOnShortcut}
                value={editor.title}
                onChange={(event) =>
                  setEditor({ ...editor, title: event.target.value })
                }
                maxLength={160}
                placeholder="What would you like to do?"
                required
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="todo-description">
                Description{" "}
                <span className="font-normal text-muted-foreground">
                  · Markdown
                </span>
              </Label>
              <Textarea
                id="todo-description"
                onKeyDown={submitOnShortcut}
                value={editor.description}
                onChange={(event) =>
                  setEditor({ ...editor, description: event.target.value })
                }
                placeholder="Add context, links, or a checklist…"
                rows={4}
              />
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setEditor(null)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={!editor.title.trim()}
                aria-keyshortcuts="Control+Enter"
              >
                {editing ? "Save changes" : "Add todo"}{" "}
                <Kbd className="text-current">Ctrl+Enter</Kbd>
              </Button>
            </div>
          </form>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">
              {todos.length
                ? `${doneCount} of ${todos.length} done`
                : "No todos yet"}
            </p>
            <Button
              size="sm"
              onClick={() => setEditor(emptyTodo())}
              disabled={Boolean(launching)}
            >
              <Plus aria-hidden="true" /> Add todo
            </Button>
          </div>
        )}

        {error && <InlineError message={error} />}
        {launching && (
          <p role="status" className="text-muted-foreground">
            {launching === "worktree"
              ? "Preparing worktree session…"
              : "Starting session…"}
          </p>
        )}
        {!workspace && todos.length > 0 && (
          <p className="text-xs text-muted-foreground">
            Open a folder to send a todo to a session.
          </p>
        )}

        {todos.length > 0 && (
          <ul className="divide-y divide-border border-t border-border">
            {todos.map((todo) => (
              <li
                key={todo.id}
                className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-1 py-3"
              >
                <Checkbox
                  className="mt-2"
                  checked={todo.done}
                  disabled={Boolean(editor || launching)}
                  aria-label={`Mark ${todo.title} ${todo.done ? "open" : "done"}`}
                  onCheckedChange={(done) =>
                    save(
                      todos.map((item) =>
                        item.id === todo.id
                          ? { ...item, done: done === true }
                          : item,
                      ),
                    )
                  }
                />
                <div className="flex min-w-0 items-start gap-1">
                  <h3
                    className={`min-w-0 flex-1 wrap-anywhere pt-1.5 font-medium ${todo.done ? "text-muted-foreground line-through" : ""}`}
                  >
                    {todo.title}
                  </h3>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    disabled={Boolean(editor || launching)}
                    aria-label={`Edit ${todo.title}`}
                    title="Edit todo"
                    onClick={() => setEditor(todo)}
                  >
                    <Pencil aria-hidden="true" />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    disabled={Boolean(editor || launching)}
                    aria-label={`Remove ${todo.title}`}
                    title="Remove todo"
                    onClick={() =>
                      save(todos.filter(({ id }) => id !== todo.id))
                    }
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                </div>
                {todo.description && (
                  <div className="col-start-2 min-w-0 overflow-auto text-muted-foreground">
                    <Markdown text={todo.description} />
                  </div>
                )}
                <div className="col-start-2 mt-1 flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!canLaunch || Boolean(editor)}
                    onClick={() => void launch(todo, false)}
                  >
                    <Send aria-hidden="true" /> Send to session
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={!canLaunch || Boolean(editor)}
                    onClick={() => void launch(todo, true)}
                  >
                    <GitBranch aria-hidden="true" />{" "}
                    {retry?.id === todo.id
                      ? "Retry worktree session"
                      : "Send in new worktree"}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
