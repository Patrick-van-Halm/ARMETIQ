import type { LiveSubagent, TimelineItem } from "./pi-events";

const prefix = "<!-- follow-up:";

// Only trailing, standalone comments are controls. Leave examples in Markdown alone.
export function splitSuggestions(text: string) {
  const suggestions = new Set<string>();
  let body = text;
  if (text.includes(prefix)) {
    body = text.trimEnd();
    while (body.endsWith("-->")) {
      const start = body.lastIndexOf("\n") + 1;
      const line = body.slice(start);
      if (!line.startsWith(prefix)) break;
      const action = line.slice(prefix.length, -3).trim();
      if (
        action &&
        action.length <= 160 &&
        !/[<>\p{Cc}\p{Bidi_Control}]/u.test(action) &&
        suggestions.size < 3
      )
        suggestions.add(action);
      body = body.slice(0, start).trimEnd();
    }
  }
  return { text: body, suggestions: [...suggestions].reverse() };
}

// Don't flash a partial control while the assistant is streaming.
export function visibleProgress(text: string) {
  const last = text.slice(text.lastIndexOf("\n") + 1);
  const partial = last && (prefix.startsWith(last) || last.startsWith(prefix));
  return splitSuggestions(partial ? text.slice(0, -last.length) : text).text;
}

export function currentSuggestions(
  items: TimelineItem[],
  firstItem?: number,
  workers: LiveSubagent[] = [],
) {
  const actions = new Set<string>();
  let parent: string[] | undefined;
  let parentDone = false;
  for (let i = items.length - 1; i >= (firstItem ?? 0); i--) {
    const item = items[i];
    if (item?.kind === "subagent-report" && item.status === "Finished") {
      for (const action of item.run.suggestions ?? []) actions.add(action);
    }
    if (item?.kind !== "message") continue;
    if (item.role === "user") break;
    if (parentDone) continue;
    if (item.progress === true && firstItem !== undefined && !item.suggestions)
      continue;
    parentDone = true;
    if (Boolean(item.progress) === (firstItem !== undefined))
      parent = item.suggestions;
  }
  for (const worker of workers) {
    if (worker.status !== "Running" && worker.status !== "Waiting") continue;
    for (const action of worker.suggestions ?? []) actions.add(action);
  }
  return actions.size ? [...new Set([...(parent ?? []), ...actions])] : parent;
}
