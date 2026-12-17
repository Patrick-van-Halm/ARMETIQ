import { markdownClasses } from "./markdown-marks";

type Kind = "folder" | "file" | "session" | "skill";
export type Chip = {
  token: string;
  kind: Kind;
  label: string;
  title: string;
  /** Session ID, skill name or workspace-relative path. */
  target: string;
};
type Segment = string | Chip;

export type MentionContext = {
  sessionTitles: Map<string, string>;
  skillNames: Set<string>;
  /** Makes sent session chips open that session. */
  openSession?: ((id: string) => void) | undefined;
  /** Makes sent file chips open the file. */
  openFile?: ((path: string) => void) | undefined;
};

const UNQUOTED_PATH = String.raw`[^\s@"\x60]`;
const UNQUOTED_MENTION = new RegExp(`^${UNQUOTED_PATH}+$`);

export function formatPathMention(path: string) {
  return `@${UNQUOTED_MENTION.test(path) ? path : JSON.stringify(path)}`;
}

// A mention becomes a chip once whitespace follows it, so typing a query stays plain text.
// Markdown emphasis (`**`, `*`, `_`, `~~`) may wrap it: `**@a.ts**` is a bold chip.
const TOKEN = String.raw`(?:^|\s)([*_~]*)(@"(?:[^"\\]|\\.)*"|@${UNQUOTED_PATH}+|#[^\s#]+|\/[\w:-]+)([*_~]*)`;
const MENTION = new RegExp(`${TOKEN}(?=\\s)`, "g");
// Sent text is final, so a mention at the very end is complete too.
const SENT_MENTION = new RegExp(`${TOKEN}(?=\\s|$)`, "g");

export const CHIP_CLASS =
  "mx-px inline-flex max-w-[min(14rem,calc(100%-2px))] h-5 items-center gap-1 rounded-md border border-border bg-muted relative -top-0.5 px-1.5 align-middle text-xs leading-none text-foreground select-none";

// Lucide paths; see public/lucide-icon-license.txt.
export const iconPaths = {
  folder:
    "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z",
  file: "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7ZM14 2v4a2 2 0 0 0 2 2h4M10 9H8M16 13H8M16 17H8",
  session:
    "M14 9a2 2 0 0 1-2 2H6l-4 4V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2zM18 9h2a2 2 0 0 1 2 2v11l-4-4h-6a2 2 0 0 1-2-2v-1",
  skill:
    "M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0zM20 3v4M22 5h-4M4 17v2M5 18H3",
};
const KIND_NAMES: Record<Kind, string> = {
  folder: "Folder",
  file: "File",
  session: "Session",
  skill: "Skill",
};

function pathKey(body: string) {
  if (!body.startsWith('"')) return body;
  try {
    return String(JSON.parse(body));
  } catch {
    return null;
  }
}

/** Splits a `path:12` or `path:12-20` file mention into its path and line suffix. */
function splitLines(key: string) {
  const match = /^(.+?):(\d+(?:-\d+)?)$/.exec(key);
  return match?.[1] && match[2]
    ? { path: match[1], lines: match[2] }
    : { path: key, lines: "" };
}

function pathLabels(paths: string[]) {
  const parts = (path: string) => path.replace(/\/$/, "").split("/");
  const counts = new Map<string, number>();
  for (const path of new Set(paths)) {
    const name = parts(path).at(-1) ?? path;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return (path: string) => {
    const segments = parts(path);
    const name = segments.at(-1) ?? path;
    return (counts.get(name) ?? 0) > 1 && segments.length > 1
      ? segments.slice(-2).join("/")
      : name;
  };
}

/** The mention without the emphasis markers that close `open`, or null when
 * markers follow it that don't close an opening one. Paths can contain
 * `_`, `*` and `~`, so only markers that mirror the opening ones are dropped. */
function withoutClose(open: string, raw: string, after: string) {
  const close = [...open].reverse().join("");
  const full = raw + after;
  if (open && full.length > close.length + 1 && full.endsWith(close))
    return full.slice(0, -close.length);
  return after ? null : raw;
}

export function segmentsOf(
  text: string,
  context: MentionContext,
  sent = false,
): Segment[] {
  const found: { start: number; token: string; kind: Kind; key: string }[] = [];
  for (const match of text.matchAll(sent ? SENT_MENTION : MENTION)) {
    const [, open = "", raw = "", after = ""] = match;
    const start =
      (match.index ?? 0) + match[0].length - raw.length - after.length;
    const token = withoutClose(open, raw, after);
    if (!token) continue;
    const body = token.slice(1);
    if (token[0] === "@") {
      const key = pathKey(body);
      if (key)
        found.push({
          start,
          token,
          kind: key.endsWith("/") ? "folder" : "file",
          key,
        });
    } else if (token[0] === "#") {
      if (context.sessionTitles.has(body))
        found.push({ start, token, kind: "session", key: body });
    } else if (context.skillNames.has(body)) {
      found.push({ start, token, kind: "skill", key: body });
    }
  }
  const pathLabel = pathLabels(
    found
      .filter(({ kind }) => kind === "file" || kind === "folder")
      .map(({ key }) => splitLines(key).path),
  );
  const segments: Segment[] = [];
  let at = 0;
  for (const { start, token, kind, key } of found) {
    if (start > at) segments.push(text.slice(at, start));
    const { path, lines } =
      kind === "file" ? splitLines(key) : { path: key, lines: "" };
    const suffix = lines ? `:${lines}` : "";
    const label =
      kind === "session"
        ? (context.sessionTitles.get(key) ?? key)
        : kind === "skill"
          ? key.replace(/^skill:/, "")
          : pathLabel(path) + suffix;
    const where = lines
      ? `, ${lines.includes("-") ? "lines" : "line"} ${lines}`
      : "";
    const detail = kind === "file" || kind === "folder" ? path + where : label;
    segments.push({
      token,
      kind,
      label,
      title: `${KIND_NAMES[kind]}: ${detail}`,
      target: path,
    });
    at = start + token.length;
  }
  if (at < text.length) segments.push(text.slice(at));
  return segments;
}

function chipIcon(kind: Kind) {
  const namespace = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(namespace, "svg");
  const path = document.createElementNS(namespace, "path");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "shrink-0 text-muted-foreground");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "12");
  svg.setAttribute("height", "12");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  path.setAttribute("d", iconPaths[kind]);
  svg.append(path);
  return svg;
}

function chipNode({ token, kind, label, title }: Chip, marks: string) {
  const chip = document.createElement("span");
  chip.contentEditable = "false";
  chip.dataset.token = token;
  chip.dataset.marks = marks;
  // The composer shows this label in a hover card (see chip-hover.tsx).
  chip.setAttribute("aria-label", title);
  chip.className = marks ? `${CHIP_CLASS} ${marks}` : CHIP_CLASS;
  const text = document.createElement("span");
  text.className = "truncate";
  text.textContent = label;
  chip.append(chipIcon(kind), text);
  return chip;
}

type Piece =
  | { chip: Chip; marks: string }
  | { text: string; className: string };

/** Emphasis a chip takes from Markdown around it; other styling stays on the text. */
const CHIP_MARKS = ["font-semibold", "italic", "line-through"];

/** Splits the draft into chips and runs of text that share Markdown styling. */
function layout(segments: Segment[]): Piece[] {
  // Chips are masked so Markdown can't match inside them, such as `__init__` in a path.
  const classes = markdownClasses(
    segments
      .map((segment) =>
        typeof segment === "string"
          ? segment
          : "".repeat(segment.token.length),
      )
      .join(""),
  );
  const pieces: Piece[] = [];
  let at = 0;
  for (const segment of segments) {
    if (typeof segment !== "string") {
      const marks = (classes[at] ?? "")
        .split(" ")
        .filter((name) => CHIP_MARKS.includes(name))
        .join(" ");
      pieces.push({ chip: segment, marks });
      at += segment.token.length;
      continue;
    }
    for (const [index, char] of segment.split("").entries()) {
      const className = classes[at + index] ?? "";
      const last = pieces.at(-1);
      if (last && "text" in last && last.className === className)
        last.text += char;
      else pieces.push({ text: char, className });
    }
    at += segment.length;
  }
  return pieces;
}

type Shape = [string, number][];

function addShape(shape: Shape, kind: string, length: number) {
  const chip = kind.startsWith("chip:");
  if (!chip && !length) return;
  const last = shape.at(-1);
  if (last && !chip && last[0] === kind) last[1] += length;
  else shape.push([kind, length]);
}

/** The editor's styled runs, or null when the browser changed its structure. */
function domShape(root: HTMLElement) {
  const shape: Shape = [];
  for (const child of root.childNodes) {
    if (child.nodeType === Node.TEXT_NODE)
      addShape(shape, "", child.textContent?.length ?? 0);
    else if (!(child instanceof HTMLElement)) return null;
    else if (child.dataset.token !== undefined)
      addShape(shape, `chip:${child.dataset.marks ?? ""}`, 0);
    else if (child.tagName === "BR" && child.dataset.end !== undefined)
      continue;
    else if (
      child.tagName === "SPAN" &&
      child.childNodes.length === 1 &&
      child.firstChild?.nodeType === Node.TEXT_NODE
    )
      addShape(shape, child.className, child.textContent?.length ?? 0);
    else return null;
  }
  return JSON.stringify(shape);
}

/** Whether the editor's Markdown styling still matches its text. */
export function marksMatch(root: HTMLElement, segments: Segment[]) {
  const shape: Shape = [];
  for (const piece of layout(segments))
    if ("chip" in piece) addShape(shape, `chip:${piece.marks}`, 0);
    else addShape(shape, piece.className, piece.text.length);
  return domShape(root) === JSON.stringify(shape);
}

function textNode({ text, className }: { text: string; className: string }) {
  const node = document.createTextNode(text);
  if (!className) return node;
  const span = document.createElement("span");
  span.className = className;
  span.append(node);
  return span;
}

export function render(root: HTMLElement, segments: Segment[]) {
  const nodes: Node[] = layout(segments).map((piece) =>
    "chip" in piece ? chipNode(piece.chip, piece.marks) : textNode(piece),
  );
  const last = segments.at(-1);
  // A trailing newline needs a line break element to show its empty line.
  if (typeof last === "string" && last.endsWith("\n")) {
    const end = document.createElement("br");
    end.dataset.end = "";
    nodes.push(end);
  }
  root.replaceChildren(...nodes);
}

function serializeNode(child: Node): string {
  if (child.nodeType === Node.TEXT_NODE) return child.textContent ?? "";
  if (!(child instanceof HTMLElement)) return "";
  if (child.dataset.token !== undefined) return child.dataset.token;
  if (child.tagName === "BR")
    return child.dataset.end === undefined ? "\n" : "";
  // Browsers can wrap dropped or restored lines in blocks, and sent messages render Markdown blocks.
  const inner = serialize(child);
  return /^(DIV|P|LI|H[1-6]|PRE|BLOCKQUOTE|TR)$/.test(child.tagName)
    ? `\n${inner}`
    : inner;
}

export function serialize(parent: Node): string {
  let out = "";
  for (const child of parent.childNodes) {
    // A trailing `<br>` only holds the last line open, such as the one a browser leaves after deleting everything.
    const placeholder =
      parent instanceof HTMLElement &&
      child instanceof HTMLElement &&
      child.tagName === "BR" &&
      !child.nextSibling;
    if (!placeholder) out += serializeNode(child);
  }
  return out;
}

function offsetOf(root: HTMLElement, node: Node, offset: number) {
  const range = document.createRange();
  range.selectNodeContents(root);
  range.setEnd(node, offset);
  return serialize(range.cloneContents()).length;
}

/** Selection start and end in the serialized draft, or undefined outside root. */
export function selectionOffsets(root: HTMLElement) {
  const selection = getSelection();
  if (!selection?.rangeCount) return undefined;
  const range = selection.getRangeAt(0);
  if (
    !root.contains(range.startContainer) ||
    !root.contains(range.endContainer)
  )
    return undefined;
  return [
    offsetOf(root, range.startContainer, range.startOffset),
    offsetOf(root, range.endContainer, range.endOffset),
  ] as const;
}

export function placeCaret(root: HTMLElement, offset: number) {
  const range = document.createRange();
  range.setStart(root, root.childNodes.length);
  let rest = offset;
  for (const [index, child] of [...root.childNodes].entries()) {
    const text =
      child.nodeType === Node.TEXT_NODE
        ? child
        : child instanceof HTMLElement &&
            child.tagName === "SPAN" &&
            child.dataset.token === undefined
          ? child.firstChild
          : null;
    if (text) {
      const length = text.textContent?.length ?? 0;
      // At the end of a styled run, the caret moves on so new text isn't styled.
      if (rest < length || (rest === length && text === child)) {
        range.setStart(text, rest);
        break;
      }
      rest -= length;
      continue;
    }
    if (rest <= 0) {
      range.setStart(root, index);
      break;
    }
    rest -= serializeNode(child).length;
    if (rest <= 0) {
      range.setStart(root, index + 1);
      break;
    }
  }
  range.collapse(true);
  const selection = getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

/** Scrolls the editor's own container, never the page, so the caret line is visible. */
export function scrollCaretIntoView(root: HTMLElement) {
  const selection = getSelection();
  if (!selection?.rangeCount) return;
  const range = selection.getRangeAt(0);
  if (!range.collapsed || !root.contains(range.startContainer)) return;
  // After a trailing newline the caret's rect reports the previous line, or none,
  // so a caret at the very end always scrolls to the bottom.
  const rest = document.createRange();
  rest.selectNodeContents(root);
  rest.setStart(range.startContainer, range.startOffset);
  if (!rest.toString().trim()) {
    root.scrollTop = root.scrollHeight;
    return;
  }
  const box = root.getBoundingClientRect();
  const rect = range.getClientRects()[0] ?? range.getBoundingClientRect();
  if (!rect.height) return;
  if (rect.bottom > box.bottom) root.scrollTop += rect.bottom - box.bottom;
  else if (rect.top < box.top) root.scrollTop -= box.top - rect.top;
}
