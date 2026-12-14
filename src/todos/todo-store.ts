import { useSyncExternalStore } from "react";
import { desktopPreferences } from "../settings/desktop-preferences";
import {
  type IssueLink,
  type IssueSource,
  isIssueLink,
  issueValidationPrompt,
  issueWorkPrompt,
  type RemoteIssue,
} from "./issue-tracker";
import {
  type IssueValidation,
  isIssueValidation,
  isValidationSession,
  type ValidationSession,
} from "./issue-validation";
import {
  isTodoScope,
  type TodoScope,
  type TodoSelectionSource,
} from "./todo-capture";
import { isTodoSessionLink, type TodoSessionLink } from "./todo-sessions";

const todosKey = "armetiq:todos:v1";
const expandedKey = "armetiq:todos:expanded";

export type Todo = {
  id: string;
  title: string;
  description: string;
  done: boolean;
  pinned?: boolean;
  source?: TodoSelectionSource;
  session?: TodoSessionLink;
  issue?: IssueLink;
  scope?: TodoScope;
  validationSession?: ValidationSession;
  validation?: IssueValidation;
};

function isSelectionSource(value: unknown): value is TodoSelectionSource {
  return (
    typeof value === "object" &&
    value !== null &&
    "sessionId" in value &&
    typeof value.sessionId === "string" &&
    "itemId" in value &&
    typeof value.itemId === "string"
  );
}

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
    typeof value.done === "boolean" &&
    (!("pinned" in value) || typeof value.pinned === "boolean") &&
    (!("source" in value) || isSelectionSource(value.source)) &&
    (!("session" in value) || isTodoSessionLink(value.session)) &&
    (!("issue" in value) || isIssueLink(value.issue)) &&
    (!("scope" in value) || isTodoScope(value.scope)) &&
    (!("validationSession" in value) ||
      isValidationSession(value.validationSession)) &&
    (!("validation" in value) || isIssueValidation(value.validation))
  );
}

// Older issue keys included the display name. Keep the checkout identity across renames.
function stableIssue(todo: Todo): Todo {
  if (!todo.issue) return todo;
  const { workspace, source, number } = todo.issue;
  let parts: unknown;
  try {
    parts = JSON.parse(workspace);
  } catch {
    return todo;
  }
  if (
    !Array.isArray(parts) ||
    typeof parts[0] !== "string" ||
    typeof parts[1] !== "string"
  )
    return todo;
  const key = JSON.stringify([parts[0], null]);
  return {
    ...todo,
    id: JSON.stringify([key, source.provider, source.repository, number]),
    issue: { ...todo.issue, workspace: key },
  };
}

const listeners = new Set<() => void>();
let cachedRaw: string | undefined;
let cachedTodos: Todo[] = [];

function readTodos(): Todo[] {
  const raw = desktopPreferences.read(todosKey);
  if (raw === cachedRaw) return cachedTodos;
  cachedRaw = raw;
  try {
    const value: unknown = JSON.parse(raw ?? "[]");
    cachedTodos = Array.isArray(value)
      ? value.filter(isTodo).map(stableIssue)
      : [];
  } catch {
    cachedTodos = [];
  }
  return cachedTodos;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useTodos() {
  return useSyncExternalStore(subscribe, readTodos);
}

// Undo toasts and sync requests can outlive a pane; always apply against the latest list.
export function updateTodos(change: (current: Todo[]) => Todo[]) {
  const current = readTodos();
  const next = change(current);
  if (next === current) return;
  cachedRaw = JSON.stringify(next);
  cachedTodos = next;
  desktopPreferences.write(todosKey, cachedRaw);
  for (const listener of listeners) listener();
}

export function readTodosExpanded() {
  return desktopPreferences.read(expandedKey) !== "false";
}

export function writeTodosExpanded(expanded: boolean) {
  if (readTodosExpanded() !== expanded)
    desktopPreferences.write(expandedKey, String(expanded));
}

export function newTodo(title: string): Todo {
  return { id: crypto.randomUUID(), title, description: "", done: false };
}

export function mergeIssues(
  todos: Todo[],
  workspace: string,
  source: IssueSource,
  issues: RemoteIssue[],
  checkedAt: string,
): Todo[] {
  const byId = new Map(todos.map((todo) => [todo.id, todo]));
  for (const { title, description, ...snapshot } of issues) {
    const id = JSON.stringify([
      workspace,
      source.provider,
      source.repository,
      snapshot.number,
    ]);
    const previous = byId.get(id);
    byId.set(id, {
      ...previous,
      id,
      title,
      description,
      done: previous?.done ?? false,
      issue: { ...snapshot, workspace, source, checkedAt },
    });
  }
  return [...byId.values()];
}

export function todoPrompt(todo: Todo, validationRoot?: string) {
  if (todo.issue)
    return validationRoot
      ? issueValidationPrompt(
          todo.issue,
          todo.title,
          todo.description,
          validationRoot,
        )
      : issueWorkPrompt(todo.issue, todo.title, todo.description);
  const scope = todo.scope ? `\n\nSource checkout: ${todo.scope.root}` : "";
  const conversation = todo.source
    ? `\n\nSource conversation: session ${todo.source.sessionId}, message ${todo.source.itemId}`
    : "";
  return todo.description
    ? `# ${todo.title}\n\n${todo.description}${scope}${conversation}`
    : todo.title + scope + conversation;
}
