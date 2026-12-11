import {
  ArrowUp,
  ListCollapse,
  LoaderCircle,
  Repeat2,
  Square,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { OptionSelect } from "@/components/option-select";
import { isDialogOpen } from "@/lib/modal";
import { Button } from "../components/ui/button";
import { HoverCard } from "../components/ui/hover-card";
import { InlineError } from "../components/ui/inline-error";
import { RevealLabel } from "../components/ui/reveal-label";
import { useToast } from "../components/ui/toast";
import {
  type ChatImage,
  IMAGE_ONLY_PROMPT,
  MAX_IMAGES,
} from "../engine/chat-image";
import { firstLoopStep } from "../engine/iterative-prompt";
import {
  canCompose,
  canConnectProvider,
  canUseSession,
  formatEffort,
  type ModelSettings,
  type ModelSettingsChange,
} from "../engine/pi-workspace-state";
import type { usePiWorkspace } from "../engine/use-pi-workspace";
import {
  type ModelChoice,
  modelKey,
  useFavoriteModels,
} from "../models/favorite-models";
import { ModelPicker } from "../models/model-picker";
import { UsageMeter } from "../models/usage-meter";
import { modelHotkeyHint, useModelHotkeys } from "../models/use-model-hotkeys";
import { useProviderNames } from "../models/use-provider-names";
import { readProviderDefaults } from "../settings/provider-defaults";
import { SpeedControl } from "../settings/speed-control";
import { ChangeSummary, type FileDiff } from "../workspace/files/git-changes";
import { AskPrompt } from "./ask-prompt";
import { ComposerScreenshots, useScreenshotPaste } from "./composer-screenshot";
import { ContextMeter } from "./context-meter";
import { EngineStatus } from "./engine-status";
import { IterativePromptPanel, loopStartHint } from "./iterative-prompt-panel";
import { AgentTimeTotal } from "./message-meta";
import { PromptInput } from "./prompt-input";
import { QueuedFollowUps } from "./queued-follow-ups";
import { SubagentPanel } from "./subagent-panel";

const pickerId = "composer-model-picker";
const noSettings: ModelSettings = {
  skills: null,
  models: [],
  active: null,
  agents: [],
  activeAgentId: null,
  activeContextWindow: null,
  supportsImages: false,
  efforts: [],
  effort: "",
  speed: "default",
};
// The last loaded settings stand in, disabled, while the next Pi engine starts.
let lastSettings = noSettings;
// The transcript marks finished compactions, so only show in-flight or failed states.
const compactionMessages = {
  running: "Compacting earlier messages to free up context…",
  finished: null,
  failed: "Could not compact earlier messages. Your chat history is unchanged.",
  cancelled: "Compaction cancelled.",
};
// Pi keeps the latest 20k tokens by default, so a smaller context has nothing to compact.
const MIN_COMPACT_TOKENS = 20_000;

// Quiet triggers for the composer toolbar, so the message stays the focus.
const settingsTriggerClass =
  "h-7 w-auto max-w-44 border-transparent bg-transparent px-1.5 text-xs text-muted-foreground shadow-none hover:bg-accent hover:text-foreground dark:border-transparent dark:bg-transparent dark:hover:bg-accent";

function ModelControls({
  settings,
  disabled,
  nameOf,
  onChange,
}: {
  settings: ModelSettings | null;
  disabled: boolean;
  nameOf: (provider: string) => string;
  onChange: (change: ModelSettingsChange) => void;
}) {
  const pending = settings === null;
  useEffect(() => {
    if (settings) lastSettings = settings;
  }, [settings]);
  const { models, active, agents, activeAgentId, efforts, effort, speed } =
    settings ?? lastSettings;
  const agentActive = activeAgentId !== null;
  const locked = disabled || pending;
  const toast = useToast();
  const favorites = useFavoriteModels();
  const selected = models.find(
    (model) => active && modelKey(model) === modelKey(active),
  );
  const current = selected ? modelKey(selected) : "";

  function select(model: ModelChoice) {
    // Another provider starts from that provider's saved defaults.
    const saved =
      model.provider === active?.provider
        ? undefined
        : readProviderDefaults()[model.provider];
    onChange({
      kind: "model",
      provider: model.provider,
      id: model.id,
      effort: saved?.effort,
      speed:
        !saved?.model || saved.model === model.id ? saved?.speed : undefined,
    });
  }

  useModelHotkeys({
    enabled: !locked && (models.length > 0 || agents.length > 0),
    cyclingEnabled: !agentActive && models.length > 0,
    models,
    favorites,
    current,
    nameOf,
    openPicker: () => document.getElementById(pickerId)?.click(),
    onSelect: select,
    onNoFavorites: () =>
      toast.show({
        id: "model-cycle",
        tone: "info",
        message: "No favorite models yet",
        detail:
          "Open the model list (Ctrl+M) and press Ctrl+D or the star to add one.",
      }),
  });

  if (!pending && !models.length && !agents.length) return null;
  return (
    <fieldset
      disabled={locked}
      className="flex min-w-0 flex-wrap items-center gap-0.5"
    >
      <legend className="sr-only">Model settings</legend>
      <ModelPicker
        id={pickerId}
        models={models}
        value={current}
        agents={{
          options: agents,
          activeId: activeAgentId,
          onSelect: (id) => onChange({ kind: "agent", id }),
        }}
        nameOf={nameOf}
        shortcut="Ctrl+M"
        hint={
          agentActive
            ? "Choose a model to change effort or speed"
            : modelHotkeyHint
        }
        disabled={locked}
        triggerClassName={`${settingsTriggerClass} max-w-52`}
        onChange={(model) => {
          if (model) select(model);
        }}
      />
      {!agentActive && (efforts.length > 0 || pending) && (
        <OptionSelect
          label="Reasoning effort"
          size="sm"
          className={settingsTriggerClass}
          value={efforts.includes(effort) ? effort : ""}
          placeholder="Effort"
          disabled={locked}
          options={efforts.map((level) => ({
            value: level,
            label: formatEffort(level),
          }))}
          onValueChange={(level) => onChange({ kind: "effort", level })}
        />
      )}
      {!agentActive && (selected || pending) && (
        <SpeedControl
          provider={selected?.provider ?? ""}
          speeds={selected?.speeds ?? []}
          value={speed}
          disabled={locked}
          size="sm"
          className={settingsTriggerClass}
          onChange={(next) => onChange({ kind: "speed", speed: next })}
        />
      )}
    </fieldset>
  );
}

type ComposerProps = {
  pi: ReturnType<typeof usePiWorkspace>;
  needsProvider: boolean;
  emptyConversation: boolean;
  connectButton: ReactNode;
  /** Uncommitted Git changes summarized above the input. */
  changes?: FileDiff[];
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
    contextTokens,
    sessionTokens,
  } = state;
  const contextWindow = modelSettings?.activeContextWindow ?? null;
  const screenshot = useScreenshotPaste(draftImages.length, (images) => {
    if (session)
      pi.setDraftImages(session.processId, (current) =>
        [...current, ...images].slice(0, MAX_IMAGES),
      );
  });
  const isRunning = state.run !== null;
  const loop = state.run?.loop;
  const compactionStatus =
    operation === "summarize"
      ? "Compacting with the current model…"
      : state.autoCompaction && compactionMessages[state.autoCompaction];
  const active = modelSettings?.active;
  const supportsImages = modelSettings?.supportsImages === true;
  const hasText = Boolean(state.draft.trim());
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
    (hasText || draftImages.length > 0) &&
    !screenshot.reading &&
    !(supportsImages && attachmentHint) &&
    (!draftImages.length || supportsImages) &&
    !state.stopping &&
    (isRunning || !state.steeringId);
  const prompt = useRef<HTMLDivElement>(null);
  const [loopOpen, setLoopOpen] = useState(false);
  const canLoop =
    Boolean(state.workspace) && canMessage && !isRunning && !state.steeringId;
  const loopEditing = loopOpen && canLoop;
  const canStartLoop = loopEditing && firstLoopStep(state.loopPlan) !== null;
  function closeLoop() {
    setLoopOpen(false);
    requestAnimationFrame(() => prompt.current?.focus({ preventScroll: true }));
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
    <footer className="px-4 pt-1 pb-3 sm:px-6">
      {state.subagents.length > 0 && (
        <div className="mx-auto max-w-3xl">
          <SubagentPanel subagents={state.subagents} />
        </div>
      )}
      {ask && !providerAuth && (
        <div className="mx-auto max-w-3xl">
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
      <form
        className="mx-auto max-w-3xl"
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
            if (!pi.readState().draft.trim()) pi.setDraft(IMAGE_ONLY_PROMPT);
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
        {changes && <ChangeSummary files={changes} onOpenFile={onOpenFile} />}
        <div className="rounded-lg border border-input bg-card transition-colors focus-within:border-primary/60">
          {loopEditing && (
            <IterativePromptPanel
              plan={state.loopPlan}
              onChange={pi.setLoopPlan}
              onStart={startLoop}
              onClose={closeLoop}
            />
          )}
          <div hidden={loopEditing} className="relative">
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
              className="max-h-48 min-h-12 resize-none border-0 bg-transparent pt-2.5 pr-9 pl-3 pb-1 shadow-none focus-visible:ring-0 focus-visible:outline-none"
              placeholder={
                ask
                  ? "Answer the question above to continue"
                  : session?.connected
                    ? !session.ready
                      ? `${promptLabel}… (you can send once the Pi engine is ready)`
                      : loop
                        ? "Draft a message for after the loop…"
                        : isRunning
                          ? "Write a follow-up… (Enter to queue)"
                          : state.workspace
                            ? `${promptLabel}… (@ for files or folders, / for skills, # for sessions${supportsImages ? ", or paste a screenshot" : ""})`
                            : `${promptLabel}…`
                    : "Open a session to send a message"
              }
              draft={state.draft}
              disabled={disabled}
              readOnly={Boolean(dialogs[0] || providerAuth)}
              setDraft={pi.setDraft}
              onPaste={screenshot.paste}
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  !event.shiftKey &&
                  !event.nativeEvent.isComposing
                ) {
                  event.preventDefault();
                  if (canSend)
                    event.currentTarget.closest("form")?.requestSubmit();
                }
              }}
            />
          </div>
          <div className="flex flex-wrap items-center gap-1 px-2 pb-2">
            <div className="flex min-w-0 flex-[1_1_10rem] items-center gap-0.5">
              <UsageMeter
                provider={modelSettings?.active?.provider}
                providerName={nameOf(modelSettings?.active?.provider ?? "")}
              />
              {(modelSettings || !modelSettingsError) && (
                <ModelControls
                  settings={modelSettings}
                  disabled={!canUseSession(state)}
                  nameOf={nameOf}
                  onChange={pi.loadModelSettings}
                />
              )}
            </div>
            <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1">
              <AgentTimeTotal
                items={state.items}
                running={Boolean(state.run)}
              />
              {(contextTokens ?? contextWindow ?? sessionTokens) !== null && (
                <ContextMeter
                  contextTokens={contextTokens}
                  contextWindow={contextWindow}
                  sessionTokens={sessionTokens}
                />
              )}
              {contextTokens !== null &&
                contextTokens > MIN_COMPACT_TOKENS &&
                !isRunning && (
                  <HoverCard
                    content="Summarize earlier messages to free up context"
                    side="top"
                  >
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label="Compact"
                      disabled={!canMessage || Boolean(state.steeringId)}
                      onClick={() => void pi.summarize()}
                    >
                      <ListCollapse
                        aria-hidden="true"
                        className="max-[760px]:hidden"
                      />
                      Compact
                    </Button>
                  </HoverCard>
                )}
              {!isRunning && (
                <Button
                  type="button"
                  size="icon-sm"
                  variant={loopEditing ? "secondary" : "ghost"}
                  aria-label="Loop prompts"
                  aria-pressed={loopEditing}
                  disabled={!canLoop}
                  className="group/reveal relative hover:z-10 focus-visible:z-10"
                  onClick={() =>
                    loopEditing ? closeLoop() : setLoopOpen(true)
                  }
                >
                  <RevealLabel className="pr-9">
                    {loopEditing ? "Back to message" : "Loop prompts"}
                  </RevealLabel>
                  <Repeat2 aria-hidden="true" className="relative" />
                </Button>
              )}
              {isRunning && (
                <Button
                  id={loop ? "stop-loop" : undefined}
                  type="button"
                  // Stop owns the primary slot unless a follow-up is ready to queue.
                  variant={loop || !hasText ? "default" : "secondary"}
                  size={loop ? "sm" : "icon-sm"}
                  className={
                    loop
                      ? undefined
                      : "group/reveal relative hover:z-10 focus-visible:z-10"
                  }
                  aria-label={
                    state.stopping ? "Stopping" : loop ? "Stop loop" : "Stop"
                  }
                  disabled={state.stopping}
                  onClick={() => void pi.stopRun()}
                >
                  {!loop && (
                    <RevealLabel className="pr-9">
                      Stop the current run
                    </RevealLabel>
                  )}
                  {state.stopping ? (
                    <LoaderCircle
                      aria-hidden="true"
                      className="relative motion-safe:animate-spin"
                    />
                  ) : (
                    <Square
                      aria-hidden="true"
                      className="relative size-2.5 rounded-[2px] fill-current"
                    />
                  )}
                  {loop && (state.stopping ? "Stopping…" : "Stop loop")}
                </Button>
              )}
              {loopEditing ? (
                <HoverCard
                  content={
                    loopStartHint(state.loopPlan) ?? "Start loop (Ctrl+Enter)"
                  }
                  side="top"
                  align="end"
                >
                  <span className="inline-flex">
                    <Button
                      type="submit"
                      size="sm"
                      aria-keyshortcuts="Control+Enter"
                      disabled={!canStartLoop}
                    >
                      <Repeat2 aria-hidden="true" /> Start loop
                    </Button>
                  </span>
                </HoverCard>
              ) : (
                (!isRunning || (!loop && hasText)) &&
                (isRunning && !loop ? (
                  <HoverCard
                    content="Queue follow-up (Enter)"
                    side="top"
                    align="end"
                  >
                    <Button
                      type="submit"
                      size="sm"
                      aria-label="Queue follow-up"
                      aria-keyshortcuts="Enter"
                      disabled={!canSend}
                    >
                      Queue
                    </Button>
                  </HoverCard>
                ) : (
                  <Button
                    type="submit"
                    size="icon-sm"
                    aria-label="Send"
                    aria-keyshortcuts="Enter"
                    className="group/reveal relative hover:z-10 focus-visible:z-10"
                    disabled={!canSend}
                  >
                    <RevealLabel className="pr-9">
                      Send
                      <span className="font-normal text-muted-foreground">
                        Enter
                      </span>
                    </RevealLabel>
                    <ArrowUp aria-hidden="true" className="relative" />
                  </Button>
                ))
              )}
            </div>
          </div>
        </div>
      </form>
    </footer>
  );
}
