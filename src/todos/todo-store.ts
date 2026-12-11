import { desktopPreferences } from "../settings/desktop-preferences";
import {
  type IssueLink,
  type IssueSource,
  isIssueLink,
  issueValidationPrompt,
  issueWorkPrompt,
  type RemoteIssue,
} from "./issue-tracker";

const todosKey = "armetiq:todos:v1";
const expandedKey = "armetiq:todos:expanded";

export type Todo = {
  id: string;
  title: string;
  description: string;
  done: boolean;
  issue?: IssueLink;
};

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
    (!("issue" in value) || isIssueLink(value.issue))
  );
}

export function readTodos(): Todo[] {
  try {
    const value: unknown = JSON.parse(
      desktopPreferences.read(todosKey) ?? "[]",
    );
    return Array.isArray(value) ? value.filter(isTodo) : [];
  } catch {
    return [];
  }
}

export function writeTodos(todos: Todo[]) {
  desktopPreferences.write(todosKey, JSON.stringify(todos));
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
      id,
      title,
      description,
      done: previous?.done ?? false,
      issue: { ...snapshot, workspace, source, checkedAt },
    });
  }
  return [...byId.values()];
}

export function todoPrompt(todo: Todo, validate = false) {
  if (todo.issue)
    return (validate ? issueValidationPrompt : issueWorkPrompt)(
      todo.issue,
      todo.title,
      todo.description,
    );
  return todo.description
    ? `# ${todo.title}\n\n${todo.description}`
    : todo.title;
}
