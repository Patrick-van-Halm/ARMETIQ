/** Bridges in-app drags (file explorer) to the composer without HTML5 drag and drop,
 * which Tauri's native file-drop handler disables inside the webview on Windows. */

import { formatPathMention } from "../../conversation/mention-editor";

type Point = { x: number; y: number };

class MentionDragEvent extends Event {
  constructor(readonly at: Point | null) {
    super("drag");
  }
}

class MentionDropEvent extends Event {
  constructor(
    readonly tokens: string[],
    readonly at: Point | undefined,
  ) {
    super("drop");
  }
}

const bus = new EventTarget();

/** Mention token for a workspace-relative path; folders end with a slash.
 * File lines append `:12` or `:12-20`. */
export function mentionToken(
  path: string,
  dir: boolean,
  lines?: { start: number; end: number },
) {
  let target = dir ? `${path}/` : path;
  if (lines && !dir)
    target += `:${lines.start}${lines.end > lines.start ? `-${lines.end}` : ""}`;
  return formatPathMention(target);
}

/** Reports the pointer during a drag, or null when it ends. */
export function dragMention(at: Point | null) {
  bus.dispatchEvent(new MentionDragEvent(at));
}

/** Drops mentions at a point, or inserts them into the composer without one. */
export function dropMention(tokens: string[], at?: Point) {
  bus.dispatchEvent(new MentionDropEvent(tokens, at));
}

export function onMentionDrag(handler: (at: Point | null) => void) {
  const listener = (event: Event) => {
    if (event instanceof MentionDragEvent) handler(event.at);
  };
  bus.addEventListener("drag", listener);
  return () => bus.removeEventListener("drag", listener);
}

export function onMentionDrop(
  handler: (tokens: string[], at: Point | undefined) => void,
) {
  const listener = (event: Event) => {
    if (event instanceof MentionDropEvent) handler(event.tokens, event.at);
  };
  bus.addEventListener("drop", listener);
  return () => bus.removeEventListener("drop", listener);
}
