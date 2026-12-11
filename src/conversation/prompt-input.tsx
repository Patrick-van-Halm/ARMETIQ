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
import { ExtendingText } from "../components/ui/extending-text";
import { HoverCard } from "../components/ui/hover-card";
import { useToast } from "../components/ui/toast";
import { displayPath, remoteFolder } from "../display-path";
import { errorText } from "../engine/pi-events";
import type { ModelSettings } from "../engine/pi-workspace-state";
import { onMentionDrag, onMentionDrop } from "../workspace/files/mention-drag";
import { useChipHover } from "./chip-hover";
import {
  formatPathMention,
  type MentionContext,
  marksMatch,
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
  // Emphasis markers may open before the mention, as in `**@file**`.
  const match = /(?:^|\s)([*_~]*)(@[^\s@"`]*|\/[\w:-]*|#[^\s#]*)$/.exec(before);
  const open = match?.[1] ?? "";
  const token = match?.[2];
  if (!token) return null;
  const kind =
    token[0] === "@" ? "paths" : token[0] === "#" ? "sessions" : "skills";
  const paths = kind === "paths";
  const after = text.slice(caret);
  const tail =
    (paths ? /^[^\s@"`]*/ : kind === "sessions" ? /^[^\s#]*/ : /^[\w:-]*/).exec(
      after,
    )?.[0] ?? "";
  const start = caret - token.length;
  // Closing emphasis markers belong to the text around the mention, not to it.
  const word = open ? (token + tail).replace(/(.)[*_~]+$/, "$1") : token + tail;
  return {
    kind,
    paths,
    open,
    start,
    end: start + word.length,
    query: word.slice(1, caret - start),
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

function droppedMention(path: string, root?: string) {
  const remote = root ? remoteFolder(root) : null;
  if (remote?.kind === "ssh") return formatPathMention(path);
  const slash = (value: string) =>
    displayPath(value).replace(/\\/g, "/").replace(/\/$/, "");
  const target = remote ? path : slash(path);
  const workspace = remote?.path ?? (root ? slash(root) : undefined);
  const base = workspace === "/" ? workspace : `${workspace}/`;
  const inside =
    workspace !== undefined &&
    (remote
      ? target.startsWith(base)
      : target.toLowerCase().startsWith(base.toLowerCase()));
  return formatPathMention(inside ? target.slice(base.length) : target);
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
              value: formatPathMention(path),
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
      (chip) => `${chip.dataset.token}\u0000${chip.getAttribute("aria-label")}`,
    );
    const stale =
      serialize(root) !== draft ||
      wanted.length !== present.length ||
      wanted.some((chip, index) => chip !== present[index]) ||
      !marksMatch(root, segments);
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
  skills: ModelSettings["skills"] | undefined;
  skillsUnavailable: boolean;
  /** Repository checkouts whose saved sessions can be mentioned. */
  sessionCheckouts: MentionCheckout[];
  draft: string;
  setDraft: (draft: string) => void;
}) {
  const listId = useId();
  const pendingCaret = useRef<number>(undefined);
  const composing = useRef(false);
  const [caret, setCaret] = useState<number>();
  const [dismissedAt, setDismissedAt] = useState<number>();
  const [selected, setSelected] = useState(0);
  const chipHover = useChipHover();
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
    root && target?.paths ? target.query : undefined,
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
    ? (pathResult?.error ??
      (pathResult
        ? "No matching files or folders."
        : "Searching files and folders…"))
    : target?.kind === "sessions"
      ? !sessions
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
  const toast = useToast();
  const editable = !disabled && !readOnly;
  const dropRef = useRef<(mentions: string[]) => void>(undefined);
  const dropOrigin = useRef<{ root: string | undefined; toastId: string }>(
    undefined,
  );
  useLayoutEffect(() => {
    if (!editable) return;
    // Each editable session/workspace visit has its own identity, even after switching back.
    dropOrigin.current = {
      root,
      toastId: `${listId}-dropped-mentions-${sessionId}-${processId}`,
    };
    return () => {
      dropOrigin.current = undefined;
    };
  }, [editable, root, listId, sessionId, processId]);
  useLayoutEffect(() => {
    dropRef.current = (mentions) => {
      if (!editable || !mentions.length) return;
      const before = draft.slice(0, caret ?? draft.length);
      const lead = !before || /\s$/.test(before) ? "" : " ";
      prompt.current?.focus({ preventScroll: true });
      replaceSelection(`${lead}${mentions.join(" ")} `);
    };
  });
  useEffect(() => {
    function dropNativePaths(paths: string[]) {
      const origin = dropOrigin.current;
      const editor = prompt.current;
      if (!origin || !editor || !paths.length) return;
      if (!origin.root) {
        dropRef.current?.(paths.map((path) => droppedMention(path)));
        return;
      }
      const isCurrent = () =>
        dropOrigin.current === origin &&
        prompt.current === editor &&
        editor.getClientRects().length > 0;
      toast.dismiss(origin.toastId);
      void invoke<string[]>("prepare_dropped_mentions", {
        root: origin.root,
        paths,
      }).then(
        (targets) => {
          if (isCurrent())
            dropRef.current?.(
              targets.map((path) => droppedMention(path, origin.root)),
            );
        },
        (error: unknown) => {
          if (!isCurrent()) return;
          toast.show({
            id: origin.toastId,
            tone: "error",
            message: "Could not add dropped files",
            detail: errorText(error, "Try adding the files with an @ mention."),
          });
        },
      );
    }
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
          if (payload.type === "drop" && inside) dropNativePaths(payload.paths);
        }
      })
      .catch(() => undefined);
    return () => {
      stopDrag();
      stopDrop();
      void listening.then((unlisten) => unlisten?.());
    };
  }, [prompt, toast]);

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
    // Keep closing emphasis, such as the second `**`, against the mention.
    const close = target.open ? (/^[*_~]*/.exec(rest)?.[0] ?? "") : "";
    const after = rest.slice(close.length);
    const space = /^\s/.test(after) ? "" : " ";
    pendingCaret.current =
      target.start + choice.value.length + close.length + 1;
    setDraft(
      draft.slice(0, target.start) + choice.value + close + space + after,
    );
    setCaret(undefined);
  }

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
                      <ExtendingText className="font-medium">
                        {choice.label}
                      </ExtendingText>
                      {choice.detail && (
                        <ExtendingText className="text-xs text-muted-foreground">
                          {choice.detail}
                        </ExtendingText>
                      )}
                    </span>
                    {choice.pill && (
                      <HoverCard
                        content={choice.pill.title}
                        side="top"
                        align="end"
                      >
                        <span className={PILL_CLASS}>
                          <Folder
                            aria-hidden="true"
                            size={12}
                            className="shrink-0 text-muted-foreground"
                          />
                          <span className="truncate">{choice.pill.label}</span>
                        </span>
                      </HoverCard>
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
        onPointerOver={chipHover.onPointerOver}
        onPointerLeave={chipHover.onPointerLeave}
        onInput={(event) => {
          chipHover.hide();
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
      {chipHover.element}
    </div>
  );
}
