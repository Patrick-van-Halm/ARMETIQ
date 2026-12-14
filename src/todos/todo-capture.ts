export type TodoSelectionDetail = {
  text: string;
  sessionId: string;
  itemId: string;
};

export type TodoSelectionSource = Pick<
  TodoSelectionDetail,
  "sessionId" | "itemId"
>;

export type TodoCapture =
  | {
      kind: "file";
      path: string;
      start: number;
      end: number;
      unsaved?: boolean;
    }
  | { kind: "page"; title: string; url: string }
  | ({ kind: "selection" } & TodoSelectionDetail);

declare global {
  interface WindowEventMap {
    "armetiq:todo-selection": CustomEvent<TodoSelectionDetail>;
  }
}

export type TodoScope = { mainRoot: string; root: string };

export function captureReference(capture: TodoCapture) {
  if (capture.kind === "page") return capture.url;
  if (capture.kind === "selection")
    return `Conversation message ${capture.itemId}`;
  const { path, start, end } = capture;
  return `${path}:L${start}${end === start ? "" : `–L${end}`}`;
}

export function isTodoScope(value: unknown): value is TodoScope {
  return (
    typeof value === "object" &&
    value !== null &&
    "mainRoot" in value &&
    typeof value.mainRoot === "string" &&
    "root" in value &&
    typeof value.root === "string"
  );
}
