import { ListCollapse } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { isDialogOpen } from "@/lib/modal";
import { Button } from "../components/ui/button";
import { InlineError } from "../components/ui/inline-error";
import { Kbd } from "../components/ui/kbd";
import {
  type ChatImage,
  IMAGE_ONLY_PROMPT,
  MAX_IMAGES,
} from "../engine/chat-image";
import { currentSuggestions } from "../engine/follow-up-suggestions";
import { firstLoopStep } from "../engine/iterative-prompt";
import {
  canCompose,
  canConnectProvider,
  canUseSession,
} from "../engine/pi-workspace-state";
import type { usePiWorkspace } from "../engine/use-pi-workspace";
import { modelKey } from "../models/favorite-models";
import { UsageMeter } from "../models/usage-meter";
import { activeAgentUsage } from "../models/usage-windows";
import { useProviderNames } from "../models/use-provider-names";
import { ChangeSummary, type FileDiff } from "../workspace/files/git-changes";
import { dropMention, mentionToken } from "../workspace/files/mention-drag";
import { AskPrompt } from "./ask-prompt";
import { useConversationAction } from "./chat-actions";
import { ComposerActions } from "./composer-actions";
import {
  canPersistConversation,
  hasComposerContent,
  isComposerSendKey,
  nextHistoryIndex,
} from "./composer-policy";
import { ComposerScreenshots, useScreenshotPaste } from "./composer-screenshot";
import { ComposerTools, useComposerFlag } from "./composer-tools";
import { EngineStatus } from "./engine-status";
import { IterativePromptPanel } from "./iterative-prompt-panel";
import { ModelHandoff } from "./model-handoff";
import { PromptInput } from "./prompt-input";
import { QueuedFollowUps } from "./queued-follow-ups";
import { ReusablePrompts } from "./reusable-prompts";
import { stackToolExecution } from "./stack-tool-execution";
import { SubagentPanel } from "./subagent-panel";

// The transcript marks finished compactions, so only show in-flight or failed states.
const compactionMessages = {
  running: "Compacting earlier messages to free up context…",
  finished: null,
  failed: "Could not compact earlier messages. Your chat history is unchanged.",
  cancelled: "Compaction cancelled.",
};

type ComposerProps = {
  pi: ReturnType<typeof usePiWorkspace>;
  needsProvider: boolean;
  emptyConversation: boolean;
  connectButton: ReactNode;
  /** Uncommitted Git changes summarized above the input. */
  changes?: FileDiff[];
  stackMember?: string | null;
  /** Opens a changed file from the summary list. */
  onOpenFile?: ((path: string) => void) | undefined;
  /** Adds pane context, such as a graph selection, to the message when it is sent. */
  attach?: {
    text: (draft: string) => string;
    images: ChatImage[];
    imagePending: boolean;
    blocked: boolean;
    summary?: string;
    onSent: () => void;
  };
};

export function ConversationComposer(props: ComposerProps) {
  return <SessionComposer key={props.pi.state.session?.processId} {...props} />;
}

function SessionComposer({
  pi,
  needsProvider,
  emptyConversation,
  connectButton,
  attach,
  changes,
  stackMember,
  onOpenFile,
}: ComposerProps) {
  const { state } = pi;
  const {
    modelSettings,
    modelSettingsError,
    session,
    operation,
    dialogs,
    providerAuth,
    draftImages,
  } = state;
  const screenshot = useScreenshotPaste(draftImages.length, (images) => {
    if (session)
      pi.setDraftImages(session.processId, (current) =>
        [...current, ...images].slice(0, MAX_IMAGES),
      );
  });
  const isRunning = state.run !== null;
  const loop = state.run?.loop;
  const stack = Boolean(state.workspace?.stackName);
  const execution = useMemo(
    () =>
      stack
        ? stackToolExecution(state.items, state.run?.firstItem, state.subagents)
        : state.subagents,
    [stack, state.items, state.run?.firstItem, state.subagents],
  );
  const compactionStatus = state.compacting
    ? "Compacting with the current model…"
    : state.autoCompaction && compactionMessages[state.autoCompaction];
  const active = modelSettings?.active;
  const supportsImages = modelSettings?.supportsImages === true;
  const hasContent = hasComposerContent(state.draft, draftImages.length);
  const screenshotHint = supportsImages
    ? null
    : "Choose a model that supports images or remove the screenshots.";
  const agentName = modelSettings?.agents.find(
    ({ id }) => id === modelSettings.activeAgentId,
  )?.name;
  const recipient =
    agentName ??
    (active
      ? (modelSettings.models.find(
          (model) => modelKey(model) === modelKey(active),
        )?.name ?? active.id)
      : null);
  const promptLabel = recipient ? `Message ${recipient}` : "Message";
  const ask = dialogs[0]?.method === "ask" ? dialogs[0] : null;
  const canMessage = canCompose(state) && !attach?.blocked;
  const attachmentHint = supportsImages
    ? attach?.imagePending
      ? "Preparing the annotated screenshot…"
      : attach && attach.images.length + draftImages.length > MAX_IMAGES
        ? "Remove a pasted screenshot to include the annotated screenshot."
        : null
    : attach && (attach.imagePending || attach.images.length)
      ? "This model can receive your marks as text, but not the screenshot."
      : null;
  const attachmentStatus = attachmentHint ?? attach?.summary;
  const canSend =
    canMessage &&
    !loop &&
    hasContent &&
    !screenshot.reading &&
    !(supportsImages && attachmentHint) &&
    (!draftImages.length || supportsImages) &&
    !state.stopping &&
    (isRunning || !state.steeringId);
  const prompt = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useComposerFlag("expanded");
  const [modifiedEnter, setModifiedEnter] = useComposerFlag("modified-enter");
  const historyIndex = useRef<number | null>(null);
  const [loopOpen, setLoopOpen] = useState(false);
  const [savedOpen, setSavedOpen] = useState(false);
  const canLoop =
    Boolean(state.workspace) && canMessage && !isRunning && !state.steeringId;
  const loopEditing = loopOpen && canLoop;
  const canStartLoop = loopEditing && firstLoopStep(state.loopPlan) !== null;
  useConversationAction((action) => {
    if (action === "focus-composer" && !loopEditing && !isDialogOpen())
      prompt.current?.focus({ preventScroll: true });
  });
  const canSaved =
    canMessage && canPersistConversation(state.workspace, session);
  const savedEditing = savedOpen && canSaved && !loopEditing;
  const suggestions =
    canMessage &&
    !loop &&
    !loopEditing &&
    !savedEditing &&
    !state.stopping &&
    !state.error &&
    !state.replyError &&
    !state.steeringId
      ? currentSuggestions(
          state.items,
          // A report can wake the parent without starting a new user request.
          state.run?.prompt === "" ? 0 : state.run?.firstItem,
          state.subagents,
        )
          ?.filter(
            (action) => !state.queue.some((item) => item.text === action),
          )
          .slice(0, 3)
      : undefined;
  function closeSaved() {
    setSavedOpen(false);
    requestAnimationFrame(() => prompt.current?.focus({ preventScroll: true }));
  }
  function closeLoop() {
    setLoopOpen(false);
    requestAnimationFrame(() => prompt.current?.focus({ preventScroll: true }));
  }
  function draftNextStep(text: string) {
    const current = pi.readState();
    if (
      current.session?.processId !== session?.processId ||
      !canCompose(current)
    )
      return;
    if (!current.draft.endsWith(text))
      pi.setDraft([current.draft.trimEnd(), text].filter(Boolean).join("\n\n"));
    requestAnimationFrame(() => {
      const editor = prompt.current;
      if (!editor) return;
      editor.focus({ preventScroll: true });
      window.getSelection()?.collapse(editor, editor.childNodes.length);
    });
  }
  function startLoop() {
    if (!canStartLoop || !pi.startLoop()) return;
    setLoopOpen(false);
    requestAnimationFrame(() => document.getElementById("stop-loop")?.focus());
  }
  const nameOf = useProviderNames(
    canConnectProvider(state) && Boolean(modelSettings),
    new Set(modelSettings?.models.map((model) => model.provider)).size,
    pi.listProviders,
  );
  // Typing is allowed while Pi starts; canSend still waits for a ready session.
  const disabled =
    !session?.connected ||
    operation === "picker" ||
    operation === "checkout" ||
    operation === "start";
  // biome-ignore lint/correctness/useExhaustiveDependencies: refocus when a different session's composer is available
  useEffect(() => {
    if (
      !needsProvider &&
      !disabled &&
      !state.startError &&
      prompt.current?.getAttribute("aria-readonly") !== "true" &&
      !isDialogOpen() &&
      !document.activeElement?.closest('[role="dialog"]:not([inert])')
    )
      prompt.current?.focus({ preventScroll: true });
  }, [needsProvider, disabled, state.startError, session?.processId]);
  return needsProvider ? (
    !emptyConversation && (
      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3 sm:px-6">
        <p className="text-sm text-muted-foreground">
          Connect a provider to continue this conversation.
        </p>
        {connectButton}
      </footer>
    )
  ) : (
    // Shrinks with a short conversation column; long questions and worker lists scroll in place.
    <footer className="flex min-h-0 flex-col px-4 pt-1 pb-3 *:w-full sm:px-6">
      {execution.length > 0 && (
        <div className="mx-auto min-h-16 max-w-3xl overflow-y-auto">
          <SubagentPanel
            subagents={execution}
            onDraftNext={
              stack && canMessage && !loopEditing ? draftNextStep : undefined
            }
          />
        </div>
      )}
      {ask && !providerAuth && (
        <div className="mx-auto flex min-h-0 max-w-3xl flex-col">
          <AskPrompt key={ask.id} request={ask} onAnswer={pi.answerDialog} />
        </div>
      )}
      {attachmentStatus && (
        <p
          role="status"
          className="mx-auto max-w-3xl pb-1 text-xs text-muted-foreground"
        >
          {attachmentStatus}
        </p>
      )}
      {/* aislop-ignore-next-line jsx-a11y/no-noninteractive-element-interactions -- Alt+P bubbles up from the native controls inside */}
      <form
        className="mx-auto max-w-3xl"
        onKeyDown={(event) => {
          const suggestion = suggestions?.[Number(event.key) - 1];
          if (
            suggestion &&
            event.altKey &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.shiftKey &&
            !event.repeat
          ) {
            event.preventDefault();
            pi.sendPrompt({ suggestion });
            return;
          }
          if (
            canSaved &&
            event.altKey &&
            !event.ctrlKey &&
            !event.metaKey &&
            event.key.toLowerCase() === "p"
          ) {
            event.preventDefault();
            if (savedEditing) closeSaved();
            else setSavedOpen(true);
          }
        }}
        onSubmit={(event) => {
          event.preventDefault();
          const current = pi.readState();
          if (
            current.session?.processId !== session?.processId ||
            !canCompose(current)
          )
            return;
          if (loopEditing) startLoop();
          else if (canSend) {
            screenshot.clearError();
            if (attach && session) {
              pi.setDraft(attach.text(state.draft));
              if (supportsImages && attach.images.length)
                pi.setDraftImages(session.processId, (current) =>
                  [...current, ...attach.images].slice(0, MAX_IMAGES),
                );
            }
            const annotated = draftImages.flatMap((image, index) => {
              const caption = image.caption?.trim();
              return caption ? [`Screenshot ${index + 1}: ${caption}`] : [];
            });
            const text = [pi.readState().draft, ...annotated]
              .filter((line) => line.trim())
              .join("\n\n");
            pi.setDraft(text || IMAGE_ONLY_PROMPT);
            if (
              session &&
              draftImages.some((image) => image.caption !== undefined)
            )
              pi.setDraftImages(session.processId, (images) =>
                images.map(({ data, mimeType }) => ({ data, mimeType })),
              );
            historyIndex.current = null;
            pi.sendPrompt();
            attach?.onSent();
          }
        }}
      >
        <QueuedFollowUps pi={pi} supportsImages={supportsImages} />
        {modelSettingsError && (
          <InlineError
            compact
            className="mb-2"
            message={modelSettingsError}
            action={{
              label: "Reload model settings",
              disabled: !canUseSession(state),
              onClick: () => void pi.loadModelSettings(),
            }}
          />
        )}
        <div role="status">
          {loop && (
            <p className="mb-2 text-xs text-muted-foreground tabular-nums">
              Pass {loop.pass} ·{" "}
              {loop.index === loop.prompts.length
                ? loop.retry
                  ? "Retrying validation"
                  : "Checking validation"
                : `Prompt ${loop.index + 1} of ${loop.prompts.length}`}
            </p>
          )}
          {state.notice?.loop && (
            <p className="mb-2 text-xs text-muted-foreground">
              {state.notice.message}
            </p>
          )}
          {compactionStatus && (
            <p className="mb-2 flex items-start gap-2 text-xs text-muted-foreground">
              <ListCollapse aria-hidden="true" className="size-4 shrink-0" />
              <span>{compactionStatus}</span>
            </p>
          )}
        </div>
        {stackMember && canMessage && !loopEditing && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="mb-1 max-w-full text-muted-foreground"
            onClick={() => dropMention([mentionToken(stackMember, true)])}
          >
            <span className="truncate">Mention @{stackMember} in chat</span>
          </Button>
        )}
        {changes && <ChangeSummary files={changes} onOpenFile={onOpenFile} />}
        {modelSettings?.fallbackWarning && state.items.length > 0 && (
          <p role="status" className="text-xs text-muted-foreground">
            {modelSettings.fallbackWarning} Your next message will include this
            chat’s context.
          </p>
        )}
        {suggestions?.length ? (
          <div className="follow-up-tray relative mx-[clamp(2rem,10%,6rem)] rounded-t-3xl border border-b-0 border-primary/50 bg-background px-2 pt-2">
            <div className="max-h-48 overflow-y-auto" aria-live="polite">
              {isRunning || state.queue.length ? (
                <span className="px-2 text-xs text-muted-foreground">
                  Add to queue
                </span>
              ) : (
                <span className="sr-only">Suggested follow-ups</span>
              )}
              {suggestions.map((suggestion, index) => (
                <Button
                  key={suggestion}
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-auto min-h-8 w-full justify-between gap-3 py-1 text-left whitespace-normal focus-visible:ring-inset"
                  aria-keyshortcuts={`Alt+${index + 1}`}
                  onClick={() => pi.sendPrompt({ suggestion })}
                >
                  <span className="wrap-anywhere">{suggestion}</span>
                  <Kbd>Alt+{index + 1}</Kbd>
                </Button>
              ))}
            </div>
          </div>
        ) : null}
        <div
          className={`rounded-xl border bg-card shadow-float transition-colors focus-within:border-primary/50 ${suggestions?.length ? "border-primary/50" : "border-border"}`}
        >
          {loopEditing && (
            <IterativePromptPanel
              plan={state.loopPlan}
              onChange={pi.setLoopPlan}
              onStart={startLoop}
              onClose={closeLoop}
            />
          )}
          {savedEditing && (
            <ReusablePrompts
              draft={state.draft}
              onInsert={draftNextStep}
              onClose={closeSaved}
            />
          )}
          <div hidden={loopEditing || savedEditing} className="relative">
            <EngineStatus
              state={state}
              className="absolute top-2 right-2 z-10"
            />
            <label htmlFor="prompt" className="sr-only">
              {promptLabel}
            </label>
            <ComposerScreenshots
              images={draftImages}
              reading={screenshot.reading}
              error={screenshot.error}
              hint={screenshotHint}
              onCaption={(image, caption) => {
                if (session)
                  pi.setDraftImages(session.processId, (current) =>
                    current.map((item) =>
                      item === image ? { ...item, caption } : item,
                    ),
                  );
              }}
              onMove={(index, direction) => {
                if (!session) return;
                pi.setDraftImages(session.processId, (images) => {
                  const next = [...images];
                  const first = next[index];
                  const second = next[index + direction];
                  if (!first || !second) return images;
                  next[index] = second;
                  next[index + direction] = first;
                  return next;
                });
              }}
              onRemove={(index) => {
                if (session)
                  pi.setDraftImages(session.processId, (current) =>
                    current.filter((_, i) => i !== index),
                  );
                screenshot.clearError();
                prompt.current?.focus({ preventScroll: true });
              }}
              onDismissError={() => {
                screenshot.clearError();
                prompt.current?.focus({ preventScroll: true });
              }}
            />
            <PromptInput
              id="prompt"
              prompt={prompt}
              root={state.workspace?.root}
              sessionId={session?.id ?? ""}
              processId={session?.processId ?? ""}
              skills={modelSettings?.skills}
              skillsUnavailable={Boolean(modelSettingsError)}
              sessionCheckouts={pi.mentionCheckouts()}
              allowDayMention={!isRunning && !loop && !loopEditing && !ask}
              className={`${expanded ? "h-[min(22rem,36dvh)]" : "max-h-48 min-h-12"} resize-none border-0 bg-transparent pt-2.5 pr-9 pl-3 pb-1 shadow-none focus-visible:ring-0 focus-visible:outline-none`}
              placeholder={
                ask
                  ? "Answer the question above to continue"
                  : session?.connected
                    ? !session.ready
                      ? `${promptLabel}… (you can send once the Pi engine is ready)`
                      : loop
                        ? "Draft a message for after the loop…"
                        : isRunning
                          ? "Write a follow-up…"
                          : state.workspace
                            ? `${promptLabel}…  (@ files, / skills, # sessions)`
                            : `${promptLabel}…`
                    : "Open a session to send a message"
              }
              draft={state.draft}
              disabled={disabled}
              readOnly={Boolean(dialogs[0] || providerAuth)}
              setDraft={(text) => {
                historyIndex.current = null;
                pi.setDraft(text);
              }}
              onPaste={screenshot.paste}
              onKeyDown={(event) => {
                if (isComposerSendKey(event, modifiedEnter)) {
                  event.preventDefault();
                  if (canSend)
                    event.currentTarget.closest("form")?.requestSubmit();
                  return;
                }
                if (
                  !canMessage ||
                  event.shiftKey ||
                  event.altKey ||
                  event.ctrlKey ||
                  event.metaKey ||
                  (event.key !== "ArrowUp" && event.key !== "ArrowDown")
                )
                  return;
                const current = historyIndex.current;
                if (
                  current === null &&
                  (state.draft || event.key !== "ArrowUp")
                )
                  return;
                const prompts = state.items.flatMap((item) =>
                  item.kind === "message" &&
                  item.role === "user" &&
                  item.text.trim() &&
                  item.text !== IMAGE_ONLY_PROMPT
                    ? [item.text]
                    : [],
                );
                if (!prompts.length) return;
                const index = nextHistoryIndex(
                  current,
                  event.key,
                  prompts.length,
                );
                event.preventDefault();
                historyIndex.current = index === prompts.length ? null : index;
                pi.setDraft(prompts[index] ?? "");
              }}
            />
          </div>
          {!loopEditing && (
            <ComposerTools
              supportsImages={supportsImages}
              canMessage={canMessage}
              attachDisabled={screenshot.reading}
              attachFiles={screenshot.attachFiles}
              imageCount={draftImages.length}
              expanded={expanded}
              onExpandedChange={setExpanded}
              savedPrompts={
                canSaved
                  ? {
                      open: savedEditing,
                      onToggle: () =>
                        savedEditing ? closeSaved() : setSavedOpen(true),
                    }
                  : null
              }
              modifiedEnter={modifiedEnter}
              onModifiedEnterChange={setModifiedEnter}
            />
          )}
          <div className="flex flex-wrap items-center gap-1 px-2 pb-2">
            <div className="flex min-w-0 flex-[1_1_10rem] items-center gap-0.5">
              <UsageMeter
                processId={state.session?.processId}
                provider={modelSettings?.active?.provider}
                modelId={modelSettings?.active?.id}
                targets={activeAgentUsage(modelSettings)}
                nameOf={nameOf}
              />
              {(modelSettings || !modelSettingsError) && (
                <ModelHandoff pi={pi} nameOf={nameOf} />
              )}
            </div>
            <ComposerActions
              pi={pi}
              canMessage={canMessage}
              canSend={canSend}
              canLoop={canLoop}
              loopEditing={loopEditing}
              canStartLoop={canStartLoop}
              hasContent={hasContent}
              modifiedEnter={modifiedEnter}
              onToggleLoop={() =>
                loopEditing ? closeLoop() : setLoopOpen(true)
              }
            />
          </div>
        </div>
      </form>
    </footer>
  );
}
