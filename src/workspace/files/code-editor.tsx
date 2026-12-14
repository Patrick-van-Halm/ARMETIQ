import {
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
  type SyntheticEvent,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { HoverCard } from "@/components/ui/hover-card";
import type { FilePosition, LineRange } from "./file-position";
import { highlightCode } from "./highlight";

export type EditorJump = { from: number; to: number; line: number };

// Matches the `leading-5` line height of the code view.
const LINE_PX = 20;

/** The 1-based lines covered by `[from, to)` of `text`. */
function linesOf(text: string, from: number, to: number) {
  const start = text.slice(0, from).split("\n").length;
  // A selection ending at a line start doesn't include that line.
  const body = text.slice(from, to).replace(/\n$/, "");
  return { anchor: start, start, end: start + body.split("\n").length - 1 };
}

/** Lines covered by the text selection inside `code`, or undefined. */
function selectedLines(code: HTMLElement) {
  const selection = getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return undefined;
  const range = selection.getRangeAt(0);
  if (!code.contains(range.commonAncestorContainer)) return undefined;
  const before = document.createRange();
  before.selectNodeContents(code);
  before.setEnd(range.startContainer, range.startOffset);
  const lead = before.toString();
  return linesOf(lead + range.toString(), lead.length, Infinity);
}

/** The nearest ancestor of `element` that scrolls vertically. */
function scrollParent(element: HTMLElement) {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (node.scrollHeight > node.clientHeight && /auto|scroll/.test(overflowY))
      return node;
  }
  return document.documentElement;
}

/** A gutter drag in progress. */
type Drag = {
  anchor: number;
  line: number;
  /** A plain click on the single selected line clears it. */
  toggle: boolean;
  gutter: HTMLElement;
  scroller: HTMLElement;
  /** The pointer's latest clientY. */
  y: number;
  frame?: number | undefined;
};

/**
 * Highlighted code with line numbers. When `onEdit` is set, a transparent
 * textarea over the highlighted text makes it editable.
 */
export function CodeEditor({
  path,
  text,
  selectable,
  selection,
  onSelect,
  onEdit,
  onSave,
  scroller,
  position,
  onPosition,
  jump,
}: {
  path: string;
  text: string;
  selectable: boolean;
  selection: LineRange | undefined;
  onSelect: (range: LineRange | undefined) => void;
  onEdit?: ((text: string) => void) | undefined;
  onSave: () => void;
  scroller: RefObject<HTMLDivElement | null>;
  position: FilePosition;
  onPosition: (position: FilePosition) => void;
  jump: EditorJump | undefined;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const initial = useRef(position);
  const applied = useRef<EditorJump>(undefined);
  useLayoutEffect(() => {
    const { top = 0, left = 0, from = 0, to = from } = initial.current;
    input.current?.setSelectionRange(from, to);
    scroller.current?.scrollTo(left, top);
  }, [scroller]);
  useLayoutEffect(() => {
    const view = scroller.current;
    if (!jump || !view || jump === applied.current) return;
    applied.current = jump;
    input.current?.setSelectionRange(jump.from, jump.to);
    const top = (jump.line - 1) * LINE_PX;
    view.scrollTo(
      view.scrollLeft,
      Math.max(0, top - Math.floor(view.clientHeight / 3)),
    );
  }, [jump, scroller]);

  const code = useMemo(() => highlightCode(path, text), [path, text]);
  const lineCount = text.split("\n").length;
  // After Escape, Tab moves focus out of the editor instead of indenting.
  const tabLeaves = useRef(false);

  const drag = useRef<Drag>(undefined);
  const stopDrag = () => {
    if (drag.current?.frame) cancelAnimationFrame(drag.current.frame);
    drag.current = undefined;
  };
  // Stop auto-scrolling if the editor unmounts mid-drag.
  useEffect(
    () => () => {
      const frame = drag.current?.frame;
      if (frame) cancelAnimationFrame(frame);
    },
    [],
  );
  /** The line under `y`, clamped to the visible part of the file view. */
  const lineAt = ({ gutter, scroller }: Drag, y: number) => {
    const view = scroller.getBoundingClientRect();
    const inView = Math.min(Math.max(y, view.top), view.bottom - 1);
    const top = gutter.getBoundingClientRect().top;
    return Math.min(
      lineCount,
      Math.max(1, Math.floor((inView - top) / LINE_PX) + 1),
    );
  };
  const selectRange = (anchor: number, line: number) =>
    onSelect({
      anchor,
      start: Math.min(anchor, line),
      end: Math.max(anchor, line),
    });
  const startPick = (event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const gutter = event.currentTarget;
    gutter.setPointerCapture(event.pointerId);
    const base = { gutter, scroller: scrollParent(gutter), y: event.clientY };
    const line = lineAt({ ...base, anchor: 0, line: 0, toggle: false }, base.y);
    const anchor = event.shiftKey && selection ? selection.anchor : line;
    const toggle =
      !event.shiftKey && selection?.start === line && selection.end === line;
    stopDrag();
    drag.current = { ...base, anchor, line, toggle };
    if (!toggle) selectRange(anchor, line);
  };
  const follow = (current: Drag) => {
    const line = lineAt(current, current.y);
    if (line === current.line) return;
    current.line = line;
    current.toggle = false;
    selectRange(current.anchor, line);
  };
  // While the pointer is past the view's top or bottom edge, scroll each
  // frame, faster the further out it is, and extend the selection.
  const autoScroll = () => {
    const current = drag.current;
    if (!current) return;
    current.frame = undefined;
    const { scroller, y } = current;
    const view = scroller.getBoundingClientRect();
    const past =
      y < view.top ? y - view.top : y > view.bottom ? y - view.bottom : 0;
    if (!past) return;
    const before = scroller.scrollTop;
    scroller.scrollTop +=
      Math.sign(past) * Math.min(40, 4 + Math.abs(past) / 3);
    follow(current);
    if (scroller.scrollTop !== before)
      current.frame = requestAnimationFrame(autoScroll);
  };
  const movePick = (event: PointerEvent<HTMLElement>) => {
    const current = drag.current;
    if (!current) return;
    current.y = event.clientY;
    follow(current);
    if (!current.frame) autoScroll();
  };
  const endPick = () => {
    if (drag.current?.toggle) onSelect(undefined);
    stopDrag();
  };
  const pickText = (event: MouseEvent<HTMLElement>) => {
    const range = selectedLines(event.currentTarget);
    if (range) onSelect(range);
  };
  const pickEdited = (event: SyntheticEvent<HTMLTextAreaElement>) => {
    const { value, selectionStart, selectionEnd } = event.currentTarget;
    onPosition({ from: selectionStart, to: selectionEnd });
    if (
      applied.current?.from === selectionStart &&
      applied.current.to === selectionEnd
    )
      return;
    if (selectable)
      onSelect(
        selectionStart === selectionEnd
          ? undefined
          : linesOf(value, selectionStart, selectionEnd),
      );
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const modified = event.ctrlKey || event.metaKey || event.altKey;
    if (modified && !event.altKey && event.key.toLowerCase() === "s") {
      event.preventDefault();
      onSave();
    } else if (event.key === "Tab" && !modified && !event.shiftKey) {
      if (tabLeaves.current) return;
      event.preventDefault();
      // insertText keeps the browser's undo history, unlike setting the value.
      document.execCommand(
        "insertText",
        false,
        /^\t/m.test(event.currentTarget.value) ? "\t" : "  ",
      );
    }
    tabLeaves.current = event.key === "Escape";
  };

  return (
    <div className="relative flex min-h-full min-w-max font-mono text-xs leading-5">
      <HoverCard
        content={
          selectable
            ? "Click a line number to select it. Drag or Shift+click to select a range."
            : undefined
        }
        side="right"
      >
        <pre
          aria-hidden="true"
          className={`sticky left-0 z-10 shrink-0 border-r border-border bg-background px-2 text-right text-muted-foreground select-none ${selectable ? "cursor-pointer hover:text-foreground" : ""}`}
          onPointerDown={selectable ? startPick : undefined}
          onPointerMove={selectable ? movePick : undefined}
          onPointerUp={selectable ? endPick : undefined}
          onPointerCancel={selectable ? stopDrag : undefined}
        >
          {Array.from({ length: lineCount }, (_, index) => index + 1).join(
            "\n",
          )}
        </pre>
      </HoverCard>
      {onEdit ? (
        <div className="relative flex-1">
          <pre aria-hidden="true" className="px-3">
            {code}
          </pre>
          <HoverCard
            content="Ctrl+S to save. Press Esc, then Tab, to leave the editor."
            side="top"
          >
            <textarea
              ref={input}
              aria-label={`Edit ${path}`}
              aria-keyshortcuts="Control+S Meta+S"
              value={text}
              wrap="off"
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
              autoCorrect="off"
              className="absolute inset-0 resize-none overflow-hidden bg-transparent px-3 font-mono text-xs leading-5 whitespace-pre text-transparent caret-foreground outline-none selection:bg-primary/30"
              onChange={(event) => {
                onPosition({
                  from: event.currentTarget.selectionStart,
                  to: event.currentTarget.selectionEnd,
                });
                onEdit(event.currentTarget.value);
              }}
              onKeyDown={onKeyDown}
              onSelect={pickEdited}
              onScroll={(event) => {
                // The textarea is sized to its text; keep it aligned with the colors.
                event.currentTarget.scrollTop = 0;
                event.currentTarget.scrollLeft = 0;
              }}
            />
          </HoverCard>
        </div>
      ) : (
        // aislop-ignore-next-line jsx-a11y/no-noninteractive-element-interactions -- reads the lines of a mouse text selection; Mention still covers the whole file
        <pre className="px-3" onMouseUp={selectable ? pickText : undefined}>
          {code}
        </pre>
      )}
      {selection && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bg-primary/10"
          style={{
            top: (selection.start - 1) * LINE_PX,
            height: (selection.end - selection.start + 1) * LINE_PX,
          }}
        />
      )}
    </div>
  );
}
