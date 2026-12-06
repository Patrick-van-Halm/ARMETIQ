import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { cn } from "cn";
import { FileText, Folder, MessagesSquare, Sparkles } from "lucide-react";
import {
  type ClipboardEvent,
  type KeyboardEvent,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { displayPath } from "../display-path";
import type { ModelSettings } from "../engine/pi-workspace-state";
import { onMentionDrag, onMentionDrop } from "../workspace/files/mention-drag";
import {
  type MentionContext,
  placeCaret,
  render,
  segmentsOf,
  selectionOffsets,
  serialize,
} from "./mention-editor";
import {
  type MentionCheckout,
  useMentionSessions,
  workspacePill,
} from "./use-mention-sessions";

function targetAt(text: string, caret: number) {
  const before = text.slice(0, caret);
  const match = /(?:^|\s)(@[^\s@"`]*|\/[\w:-]*|#[^\s#]*)$/.exec(before);
  const token = match?.[1];
  if (!token) return null;
  const kind =
    token[0] === "@" ? "paths" : token[0] === "#" ? "sessions" : "skills";
  const paths = kind === "paths";
  const after = text.slice(caret);
  const tail =
    (paths ? /^[^\s@"`]*/ : kind === "sessions" ? /^[^\s#]*/ : /^[\w:-]*/).exec(
      after,
    )?.[0] ?? "";
  return {
    kind,
    paths,
    start: caret - token.length,
    end: caret + tail.length,
    query: token.slice(1),
  };
}

export type Choice = {
  label: string;
  value: string;
  detail?: string;
  /** A trailing pill, such as a session's workspace. */
  pill?: { label: string; title: string };
};

const PILL_CLASS =
  "ml-auto inline-flex h-5 max-w-[45%] shrink-0 items-center gap-1 rounded-md border border-border bg-muted px-1.5 text-xs leading-none text-foreground";

/** Mention for a dropped path: relative inside the workspace, absolute outside it. */
function droppedMention(path: string, root: string | undefined) {
  const slash = (value: string) =>
    displayPath(value).replace(/\\/g, "/").replace(/\/$/, "");
  const full = slash(path);
  const base = root ? `${slash(root)}/` : undefined;
  const inside = base && full.toLowerCase().startsWith(base.toLowerCase());
  const target = inside ? full.slice(base.length) : full;
  return `@${/\s|"/.test(target) ? JSON.stringify(target) : target}`;
}

function usePathMatches(
  sessionId: string,
  processId: string,
  query: string | undefined,
) {
  const [result, setResult] = useState<{
    query: string;
    choices: Choice[];
    error?: string;
  }>();
  useEffect(() => {
    if (query === undefined) return;
    let current = true;
    const timer = window.setTimeout(() => {
      void invoke<string[]>("find_workspace_paths", {
        sessionId,
        processId,
        query,
      }).then(
        (paths) => {
          if (!current) return;
          setResult({
            query,
            choices: paths.map((path) => ({
              label: path,
              value: `@${/\s|"/.test(path) ? JSON.stringify(path) : path}`,
            })),
          });
        },
        () => {
          if (current)
            setResult({
              query,
              choices: [],
              error: "Could not search for files or folders.",
            });
        },
      );
    }, 100);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [sessionId, processId, query]);
  return result?.query === query ? result : undefined;
}

/** Keeps the editor DOM in step with the draft string, which stays the source of truth. */
function useEditorSync(
  prompt: RefObject<HTMLDivElement | null>,
  draft: string,
  context: MentionContext,
  pendingCaretRef: RefObject<number | undefined>,
  composing: RefObject<boolean>,
) {
  useLayoutEffect(() => {
    const root = prompt.current;
    if (!root || composing.current) return;
    const segments = segmentsOf(draft, context);
    const wanted = segments
      .filter((segment) => typeof segment !== "string")
      .map(({ token, title }) => `${token}\u0000${title}`);
    const present = [...root.querySelectorAll<HTMLElement>("[data-token]")].map(
      (chip) => `${chip.dataset.token}\u0000${chip.title}`,
    );
    const stale =
      serialize(root) !== draft ||
      wanted.length !== present.length ||
      wanted.some((chip, index) => chip !== present[index]);
    let caret = pendingCaretRef.current;
    pendingCaretRef.current = undefined;
    if (stale) {
      if (caret === undefined && document.activeElement === root)
        caret = selectionOffsets(root)?.[1];
      render(root, segments);
    }
    if (caret !== undefined && document.activeElement === root)
      placeCaret(root, caret);
  });
}

export function PromptInput({
  prompt,
  sessionId,
  processId,
  stack,
  skills,
  skillsUnavailable,
  sessionCheckouts,
  draft,
  setDraft,
  onKeyDown,
  onPaste,
  root,
  disabled,
  readOnly,
  placeholder,
  className,
  ...props
}: {
  id?: string;
  "aria-labelledby"?: string;
  className?: string;
  placeholder?: string;
  disabled?: boolean;
  readOnly?: boolean;
  onPaste?: (event: ClipboardEvent<HTMLDivElement>) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  prompt: RefObject<HTMLDivElement | null>;
  /** Workspace root; dropped files inside it become relative mentions. */
  root: string | undefined;
  sessionId: string;
  processId: string;
  stack: boolean;
  skills: ModelSettings["skills"] | undefined;
  skillsUnavailable: boolean;
  /** Checkouts whose saved sessions can be mentioned; null when mentions are unavailable. */
  sessionCheckouts: MentionCheckout[] | null;
  draft: string;
  setDraft: (draft: string) => void;
}) {
  const listId = useId();
  const pendingCaret = useRef<number>(undefined);
  const composing = useRef(false);
  const [caret, setCaret] = useState<number>();
  const [dismissedAt, setDismissedAt] = useState<number>();
  const [selected, setSelected] = useState(0);
  const target =
    !disabled && !readOnly && caret !== undefined && caret !== dismissedAt
      ? targetAt(draft, caret)
      : null;
  // Reload whenever the session picker opens, so new and renamed sessions appear.
  const loaded = useMentionSessions(
    sessionCheckouts,
    target?.kind === "sessions",
  );
  const sessions = loaded?.sessions.filter(({ id }) => id !== sessionId);
  const context: MentionContext = {
    sessionTitles: new Map(
      (sessions ?? []).map(({ id, title }) => [id, title.trim() || id]),
    ),
    skillNames: new Set((skills ?? []).map(({ name }) => name)),
  };
  useEditorSync(prompt, draft, context, pendingCaret, composing);
  const pathResult = usePathMatches(
    sessionId,
    processId,
    !stack && target?.paths ? target.query : undefined,
  );
  const query = target?.query.toLowerCase() ?? "";
  const choices: Choice[] = !target
    ? []
    : target.paths
      ? (pathResult?.choices ?? [])
      : target.kind === "sessions"
        ? (sessions ?? [])
            .map((session) => ({
              label: session.title.trim() || "Untitled session",
              value: `#${session.id}`,
              pill: workspacePill(session),
            }))
            .filter(({ label, pill }) =>
              `${label}\n${pill.label}`.toLowerCase().includes(query),
            )
            .slice(0, 50)
        : (skills ?? [])
            .filter(({ name }) => name.toLowerCase().includes(query))
            .slice(0, 12)
            .map(({ name, description }) => ({
              label: name.replace(/^skill:/, ""),
              value: `/${name}`,
              detail: description,
            }));
  const activeIndex = Math.min(selected, choices.length - 1);
  const activeId = activeIndex >= 0 ? `${listId}-${activeIndex}` : undefined;
  const status = target?.paths
    ? stack
      ? "File and folder search is available in single-repository workspaces."
      : (pathResult?.error ??
        (pathResult
          ? "No matching files or folders."
          : "Searching files and folders…"))
    : target?.kind === "sessions"
      ? sessionCheckouts === null
        ? "Session mentions are available in single-repository workspaces."
        : !sessions
          ? "Loading sessions…"
          : (loaded?.error ??
            (sessions.length
              ? "No sessions match that title or workspace."
              : "No other saved sessions yet."))
      : skillsUnavailable || skills === null
        ? "Could not load skills for this session."
        : skills
          ? "No matching skills."
          : "Loading skills…";
  const heading = target?.paths
    ? "Files and folders"
    : target?.kind === "sessions"
      ? "Sessions"
      : "Skills";
  const Icon = target?.kind === "sessions" ? MessagesSquare : Sparkles;

  useEffect(() => {
    if (activeId)
      document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [activeId]);

  useEffect(() => {
    function track() {
      const root = prompt.current;
      if (!root || document.activeElement !== root) return;
      const offsets = selectionOffsets(root);
      const next =
        offsets && offsets[0] === offsets[1] ? offsets[0] : undefined;
      setCaret(next);
      setDismissedAt((previous) => (next === previous ? previous : undefined));
    }
    document.addEventListener("selectionchange", track);
    return () => document.removeEventListener("selectionchange", track);
  }, [prompt]);

  const [dragging, setDragging] = useState(false);
  /** Inserts mentions; native drops pass absolute paths to convert first. */
  const dropRef =
    useRef<(mentions: string[], nativePaths?: boolean) => void>(undefined);
  useLayoutEffect(() => {
    dropRef.current = (mentions, nativePaths) => {
      if (disabled || readOnly || !mentions.length) return;
      const before = draft.slice(0, caret ?? draft.length);
      const lead = !before || /\s$/.test(before) ? "" : " ";
      const text = (
        nativePaths
          ? mentions.map((path) => droppedMention(path, root))
          : mentions
      ).join(" ");
      prompt.current?.focus({ preventScroll: true });
      replaceSelection(`${lead}${text} `);
    };
  });
  useEffect(() => {
    // Native drops report physical pixels; in-app drags report CSS pixels.
    const over = (x: number, y: number, scale = window.devicePixelRatio) => {
      const box = prompt.current?.closest("form")?.getBoundingClientRect();
      return Boolean(
        box?.width &&
          x / scale >= box.left &&
          x / scale <= box.right &&
          y / scale >= box.top &&
          y / scale <= box.bottom,
      );
    };
    const stopDrag = onMentionDrag((at) =>
      setDragging(Boolean(at && over(at.x, at.y, 1))),
    );
    const stopDrop = onMentionDrop((mentions, at) => {
      if (at ? over(at.x, at.y, 1) : prompt.current?.offsetParent)
        dropRef.current?.(mentions);
    });
    const listening = getCurrentWebview()
      .onDragDropEvent(({ payload }) => {
        if (payload.type === "leave") setDragging(false);
        else {
          const inside = over(payload.position.x, payload.position.y);
          setDragging(payload.type !== "drop" && inside);
          if (payload.type === "drop" && inside)
            dropRef.current?.(payload.paths, true);
        }
      })
      .catch(() => undefined);
    return () => {
      stopDrag();
      stopDrop();
      void listening.then((unlisten) => unlisten?.());
    };
  }, [prompt]);

  function replaceSelection(text: string) {
    const root = prompt.current;
    const [start, end] = (root && selectionOffsets(root)) ?? [
      draft.length,
      draft.length,
    ];
    pendingCaret.current = start + text.length;
    setDraft(draft.slice(0, start) + text + draft.slice(end));
    setSelected(0);
  }

  function insert(choice: Choice) {
    if (!target) return;
    const rest = draft.slice(target.end);
    const space = /^\s/.test(rest) ? "" : " ";
    pendingCaret.current = target.start + choice.value.length + 1;
    setDraft(draft.slice(0, target.start) + choice.value + space + rest);
    setCaret(undefined);
  }

  const editable = !disabled && !readOnly;
  return (
    <div className="relative">
      {dragging && (
        <p className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-md border border-dashed border-primary bg-card/90 text-sm text-muted-foreground">
          Drop to mention files
        </p>
      )}
      {target && (
        <div className="absolute inset-x-0 bottom-full z-20 mb-2 overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground shadow-lg">
          <p className="flex items-center justify-between gap-2 border-b border-border px-3 py-2 text-xs font-medium text-muted-foreground">
            {heading}
            {choices.length > 0 && (
              <span className="hidden font-normal sm:inline">
                ↑↓ Navigate · Enter or Tab to insert
              </span>
            )}
          </p>
          {choices.length > 0 ? (
            <div
              id={listId}
              role="listbox"
              aria-label={heading}
              className="max-h-[min(14rem,35vh)] overflow-y-auto p-1"
            >
              {choices.map((choice, index) => {
                const ChoiceIcon = target.paths
                  ? choice.label.endsWith("/")
                    ? Folder
                    : FileText
                  : Icon;
                return (
                  <button
                    key={choice.value}
                    id={`${listId}-${index}`}
                    role="option"
                    aria-selected={index === activeIndex}
                    type="button"
                    tabIndex={-1}
                    className="flex w-full min-w-0 items-start gap-2 overflow-hidden rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent aria-selected:bg-accent aria-selected:text-accent-foreground"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => insert(choice)}
                  >
                    <ChoiceIcon
                      aria-hidden="true"
                      size={15}
                      className="mt-0.5 shrink-0 text-muted-foreground"
                    />
                    <span className="min-w-0">
                      <span
                        className="block truncate font-medium"
                        title={choice.label}
                      >
                        {choice.label}
                      </span>
                      {choice.detail && (
                        <span
                          className="block truncate text-xs text-muted-foreground"
                          title={choice.detail}
                        >
                          {choice.detail}
                        </span>
                      )}
                    </span>
                    {choice.pill && (
                      <span className={PILL_CLASS} title={choice.pill.title}>
                        <Folder
                          aria-hidden="true"
                          size={12}
                          className="shrink-0 text-muted-foreground"
                        />
                        <span className="truncate">{choice.pill.label}</span>
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ) : (
            <p
              role="status"
              className="px-3 py-2 text-sm text-muted-foreground"
            >
              {status}
            </p>
          )}
        </div>
      )}
      {/* biome-ignore lint/a11y/useSemanticElements: a textarea cannot render inline mention chips */}
      <div
        {...props}
        ref={prompt}
        role="textbox"
        tabIndex={disabled ? -1 : 0}
        aria-multiline="true"
        aria-disabled={disabled || undefined}
        aria-readonly={readOnly || undefined}
        aria-placeholder={placeholder}
        data-placeholder={placeholder}
        data-empty={draft ? undefined : ""}
        contentEditable={editable ? "plaintext-only" : false}
        suppressContentEditableWarning
        aria-controls={activeId ? listId : undefined}
        aria-activedescendant={activeId}
        className={cn(
          "w-full overflow-y-auto text-base break-words whitespace-pre-wrap outline-none data-empty:before:pointer-events-none data-empty:before:text-muted-foreground data-empty:before:content-[attr(data-placeholder)] aria-disabled:cursor-not-allowed aria-disabled:opacity-50 md:text-sm",
          className,
        )}
        onInput={(event) => {
          if (composing.current) return;
          const root = event.currentTarget;
          setDraft(serialize(root));
          setCaret(selectionOffsets(root)?.[1]);
          setDismissedAt(undefined);
          setSelected(0);
        }}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={(event) => {
          composing.current = false;
          setDraft(serialize(event.currentTarget));
        }}
        onPaste={(event) => {
          onPaste?.(event);
          if (event.defaultPrevented || !editable) return;
          event.preventDefault();
          const text = event.clipboardData
            .getData("text/plain")
            .replace(/\r\n?/g, "\n");
          if (text) replaceSelection(text);
        }}
        onDrop={(event) => event.preventDefault()}
        onBlur={() => {
          setCaret(undefined);
          setDismissedAt(undefined);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (target) {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              setDismissedAt(caret);
              return;
            }
            if (
              choices.length &&
              (event.key === "ArrowDown" || event.key === "ArrowUp")
            ) {
              event.preventDefault();
              setSelected(
                (activeIndex +
                  choices.length +
                  (event.key === "ArrowDown" ? 1 : -1)) %
                  choices.length,
              );
              return;
            }
            const choice = choices[activeIndex];
            if (
              choice &&
              !event.shiftKey &&
              (event.key === "Enter" || event.key === "Tab")
            ) {
              event.preventDefault();
              insert(choice);
              return;
            }
          }
          if (event.key === "Enter" && event.shiftKey && editable) {
            event.preventDefault();
            replaceSelection("\n");
            return;
          }
          onKeyDown?.(event);
        }}
      />
    </div>
  );
}
