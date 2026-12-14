import { providerName } from "./issue-tracker";
import type { Todo } from "./todo-store";

export const todoFilters = {
  all: "All todos",
  open: "Open",
  done: "Done",
  local: "Local",
  issues: "Issues",
};

export function isFinished(todo: Todo) {
  return todo.done || todo.issue?.state === "closed";
}

export function todoGroup(todo: Todo) {
  return (isFinished(todo) ? 2 : 0) + (todo.pinned ? 0 : 1);
}

export function visibleTodos(todos: Todo[], filter: string, search: string) {
  const query = search.trim().toLowerCase();
  return todos
    .filter((todo) => {
      if (filter === "open" && isFinished(todo)) return false;
      if (filter === "done" && !isFinished(todo)) return false;
      if (filter === "local" && todo.issue) return false;
      if (filter === "issues" && !todo.issue) return false;
      const issue = todo.issue
        ? `${providerName[todo.issue.source.provider]} ${todo.issue.source.repository} #${todo.issue.number}`
        : "";
      return `${todo.title}\n${todo.description}\n${issue}\n${todo.session?.title ?? ""}`
        .toLowerCase()
        .includes(query);
    })
    .sort((left, right) => todoGroup(left) - todoGroup(right));
}

export function moveTodo(todos: Todo[], id: string, targetId: string): Todo[] {
  const from = todos.findIndex((todo) => todo.id === id);
  const to = todos.findIndex((todo) => todo.id === targetId);
  const todo = todos[from];
  const target = todos[to];
  if (!todo || !target || from === to || todoGroup(todo) !== todoGroup(target))
    return todos;
  const next = [...todos];
  next.splice(from, 1);
  next.splice(to, 0, todo);
  return next;
}

export function restoreRemoved(
  current: Todo[],
  before: Todo[],
  ids: Set<string>,
) {
  const next = [...current];
  let anchor = next.length;
  for (let index = before.length - 1; index >= 0; index--) {
    const todo = before[index];
    if (!todo) continue;
    const position = next.findIndex(({ id }) => id === todo.id);
    if (position >= 0) anchor = position;
    else if (ids.has(todo.id)) next.splice(anchor, 0, todo);
  }
  return next;
}
