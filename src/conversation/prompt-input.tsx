import { cn } from "cn";
import { MessagesSquare, Sparkles } from "lucide-react";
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
import type { ModelSettings } from "../engine/pi-workspace-state";
import { useChipHover } from "./chip-hover";
import {
  type MentionContext,
  marksMatch,
  placeCaret,
  render,
  scrollCaretIntoView,
  segmentsOf,
  selectionOffsets,
  serialize,
} from "./mention-editor";
import { type Choice, targetAt, usePathMatches } from "./mention-lookup";
import { MentionMenu, ReferenceSummary } from "./mention-menu";
import { pastedText } from "./paste-text";
import { useMentionDrop } from "./use-mention-drop";
import {
  type MentionCheckout,
  useMentionSessions,
  workspacePill,
} from "./use-mention-sessions";
import { useReferenceStamps } from "./use-reference-stamps";

/** Keeps the editor DOM in step with the draft string, which stays the source of truth. */
function useEditorSync(
  prompt: RefObject<HTMLDivElement | null>,
  draft: string,
  context: MentionContext,
  pendingCaretRef: RefObject<number | undefined>,
  composing: RefObject<boolean>,
) {
  const lastDraft = useRef(draft);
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
    // Layout is already grown to the new content here, so the caret line is measurable.
    if (draft !== lastDraft.current && document.activeElement === root)
      scrollCaretIntoView(root);
    lastDraft.current = draft;
  });
}

export function PromptInput({
  prompt,
  sessionId,
  processId,
  skills,
  skillsUnavailable,
  sessionCheckouts,
  allowDayMention,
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
  allowDayMention: boolean;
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
  const knownReferences = segmentsOf(draft, context, true).filter(
    (segment) => typeof segment !== "string",
  );
  const fileWarnings = useReferenceStamps(
    processId ? root : undefined,
    knownReferences
      .filter(({ kind }) => kind === "file")
      .map(({ target }) => target),
    prompt,
  );
  const missingSessions =
    loaded && !loaded.error && sessionCheckouts.length > 0
      ? [
          ...draft.matchAll(
            /(?:^|\s)#([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?=\s|$)/gi,
          ),
        ].flatMap(([, id]) =>
          id && !context.sessionTitles.has(id) && id !== sessionId
            ? [`#${id}`]
            : [],
        )
      : [];
  const missingSkills =
    skills && !skillsUnavailable
      ? [...draft.matchAll(/(?:^|\s)\/(skill:[\w:-]+)(?=\s|$)/g)].flatMap(
          ([, name]) =>
            name && !context.skillNames.has(name) ? [`/${name}`] : [],
        )
      : [];
  const missingReferences = [
    ...new Set([...missingSessions, ...missingSkills]),
  ];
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
  if (
    allowDayMention &&
    target?.kind === "sessions" &&
    !target.open &&
    "yesterday".startsWith(query)
  ) {
    choices.splice(query ? 0 : 1, 0, {
      label: "#yesterday",
      value: "#yesterday",
      detail: "Tool activity across unarchived chats, without transcripts",
    });
  }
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

  const editable = !disabled && !readOnly;
  function insertMentions(mentions: string[]) {
    const before = draft.slice(0, caret ?? draft.length);
    const lead = !before || /\s$/.test(before) ? "" : " ";
    prompt.current?.focus({ preventScroll: true });
    replaceSelection(`${lead}${mentions.join(" ")} `);
  }
  const dragging = useMentionDrop({
    prompt,
    editable,
    root,
    sessionId,
    processId,
    insertMentions,
  });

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
      <ReferenceSummary
        references={knownReferences}
        missing={missingReferences}
        fileWarnings={fileWarnings}
      />
      {dragging && (
        <p className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-md border border-dashed border-primary bg-card/90 text-sm text-muted-foreground">
          Drop to mention files
        </p>
      )}
      {target && (
        <MentionMenu
          listId={listId}
          heading={heading}
          choices={choices}
          activeIndex={activeIndex}
          paths={target.paths}
          pathError={pathResult?.error}
          status={status}
          Icon={Icon}
          onPick={insert}
        />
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
          const offsets = selectionOffsets(event.currentTarget);
          const text = pastedText(
            event.clipboardData.getData("text/plain"),
            draft,
            offsets?.[0] ?? draft.length,
          );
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
              !event.altKey &&
              !event.ctrlKey &&
              !event.metaKey &&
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
          if (event.defaultPrevented || !editable) return;
          // The browser's own Enter and selection delete can leave a placeholder newline at the end.
          const offsets = selectionOffsets(event.currentTarget);
          const lineBreak =
            event.key === "Enter" &&
            !event.altKey &&
            !event.ctrlKey &&
            !event.metaKey;
          const deleteSelection =
            (event.key === "Backspace" || event.key === "Delete") &&
            offsets !== undefined &&
            offsets[0] !== offsets[1];
          if (lineBreak || deleteSelection) {
            event.preventDefault();
            replaceSelection(lineBreak ? "\n" : "");
          }
        }}
      />
      {chipHover.element}
    </div>
  );
}
