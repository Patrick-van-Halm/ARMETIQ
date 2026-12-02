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
import { InlineError } from "../components/ui/inline-error";
import { useToast } from "../components/ui/toast";
import { MAX_IMAGES } from "../engine/chat-image";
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
import { modelHotkeyHint, useModelHotkeys } from "../models/use-model-hotkeys";
import { useProviderNames } from "../models/use-provider-names";
import { readProviderDefaults } from "../settings/provider-defaults";
import { SpeedControl } from "../settings/speed-control";
import { AskPrompt } from "./ask-prompt";
import { ComposerScreenshots, useScreenshotPaste } from "./composer-screenshot";
import { IterativePromptPanel, loopStartHint } from "./iterative-prompt-panel";
import { PromptInput } from "./prompt-input";
import { QueuedFollowUps } from "./queued-follow-ups";
import { agentTime, formatDuration } from "./reply-stats";

const pickerId = "composer-model-picker";
const compactTokens = new Intl.NumberFormat(undefined, { notation: "compact" });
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
  settings: ModelSettings;
  disabled: boolean;
  nameOf: (provider: string) => string;
  onChange: (change: ModelSettingsChange) => void;
}) {
  const { models, active, efforts, effort, speed } = settings;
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
    enabled: !disabled && models.length > 0,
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

  if (!models.length) return null;
  return (
    <fieldset
      disabled={disabled}
      className="flex min-w-0 flex-wrap items-center gap-0.5"
    >
      <legend className="sr-only">Model settings</legend>
      <ModelPicker
        id={pickerId}
        models={models}
        value={current}
        nameOf={nameOf}
        shortcut="Ctrl+M"
        hint={modelHotkeyHint}
        disabled={disabled}
        triggerClassName={`${settingsTriggerClass} max-w-52`}
        onChange={(model) => {
          if (model) select(model);
        }}
      />
      {efforts.length > 0 && (
        <OptionSelect
          label="Reasoning effort"
          title="Reasoning effort"
          size="sm"
          className={settingsTriggerClass}
          value={efforts.includes(effort) ? effort : ""}
          placeholder="Effort"
          options={efforts.map((level) => ({
            value: level,
            label: formatEffort(level),
          }))}
          onValueChange={(level) => onChange({ kind: "effort", level })}
        />
      )}
      {selected && (
        <SpeedControl
          provider={selected.provider}
          speeds={selected.speeds}
          value={speed}
          disabled={disabled}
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
};

export function ConversationComposer(props: ComposerProps) {
  return <SessionComposer key={props.pi.state.session?.processId} {...props} />;
}

function SessionComposer({
  pi,
  needsProvider,
  emptyConversation,
  connectButton,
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
  const tokenCount = contextTokens ?? contextWindow ?? sessionTokens;
  const tokenTooltip = [
    contextTokens !== null &&
      `Estimated context: ${contextTokens.toLocaleString()} tokens`,
    contextWindow !== null &&
      `Context limit: ${contextWindow.toLocaleString()} tokens`,
    sessionTokens !== null &&
      `Session total: ${sessionTokens.toLocaleString()} tokens`,
  ]
    .filter(Boolean)
    .join(" · ");
  const totalAgentTime = agentTime(state.items);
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
  const screenshotHint = !supportsImages
    ? "Choose a model that supports images or remove the screenshots."
    : !hasText
      ? "Add a message to send with your screenshots."
      : null;
  const recipient = active
    ? (modelSettings.models.find(
        (model) => modelKey(model) === modelKey(active),
      )?.name ?? active.id)
    : null;
  const promptLabel = recipient ? `Message ${recipient}` : "Message";
  const ask = dialogs[0]?.method === "ask" ? dialogs[0] : null;
  const canMessage = canCompose(state);
  const canSend =
    canMessage &&
    !loop &&
    hasText &&
    !screenshot.reading &&
    (!draftImages.length || supportsImages) &&
    !state.stopping &&
    (isRunning || !state.steeringId);
  const prompt = useRef<HTMLDivElement>(null);
  const [loopOpen, setLoopOpen] = useState(false);
  const canLoop = canMessage && !isRunning && !state.steeringId;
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
      !isDialogOpen()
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
      {ask && !providerAuth && (
        <div className="mx-auto max-w-3xl">
          <AskPrompt key={ask.id} request={ask} onAnswer={pi.answerDialog} />
        </div>
      )}
      <form
        className="mx-auto max-w-3xl"
        onSubmit={(event) => {
          event.preventDefault();
          if (loopEditing) startLoop();
          else if (canSend) {
            screenshot.clearError();
            pi.sendPrompt();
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
        <div className="rounded-lg border border-input bg-card transition-colors focus-within:border-primary/60">
          {loopEditing && (
            <IterativePromptPanel
              plan={state.loopPlan}
              onChange={pi.setLoopPlan}
              onStart={startLoop}
              onClose={closeLoop}
            />
          )}
          <div hidden={loopEditing}>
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
              root={
                state.workspace?.stackName ? undefined : state.workspace?.root
              }
              sessionId={session?.id ?? ""}
              processId={session?.processId ?? ""}
              stack={Boolean(state.workspace?.stackName)}
              skills={modelSettings?.skills}
              skillsUnavailable={Boolean(modelSettingsError)}
              sessions={
                state.workspace?.stackName
                  ? null
                  : (state.checkouts
                      .find(({ root }) => root === state.workspace?.root)
                      ?.sessions.filter(
                        ({ id, archived, empty }) =>
                          !archived && !empty && id !== session?.id,
                      )
                      .map(({ id, title }) => ({
                        label: title,
                        value: `#${id}`,
                      })) ?? [])
              }
              className="max-h-48 min-h-12 resize-none border-0 bg-transparent px-3 pt-2.5 pb-1 shadow-none focus-visible:ring-0 focus-visible:outline-none"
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
                          : `${promptLabel}… (@ for files or folders, / for skills, # for sessions${supportsImages ? ", or paste a screenshot" : ""})`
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
            <div className="min-w-0 flex-[1_1_10rem]">
              {modelSettings && (
                <ModelControls
                  settings={modelSettings}
                  disabled={!canUseSession(state)}
                  nameOf={nameOf}
                  onChange={pi.loadModelSettings}
                />
              )}
            </div>
            <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1">
              {totalAgentTime >= 1000 && (
                <span
                  className="px-1 text-muted-foreground text-xs tabular-nums"
                  title="Total time the agent spent on replies in this session"
                >
                  {formatDuration(totalAgentTime)} agent time
                </span>
              )}
              {tokenCount !== null && (
                <span
                  className="px-1 text-muted-foreground text-xs tabular-nums"
                  title={tokenTooltip}
                >
                  {compactTokens.format(tokenCount)}
                  {contextTokens !== null &&
                    contextWindow !== null &&
                    ` / ${compactTokens.format(contextWindow)}`}{" "}
                  {contextTokens !== null
                    ? "context tokens"
                    : contextWindow !== null
                      ? "context limit"
                      : "session tokens"}
                </span>
              )}
              {contextTokens !== null &&
                contextTokens > MIN_COMPACT_TOKENS &&
                !isRunning && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label="Compact"
                    title="Summarize earlier messages to free up context"
                    disabled={!canMessage || Boolean(state.steeringId)}
                    onClick={() => void pi.summarize()}
                  >
                    <ListCollapse
                      aria-hidden="true"
                      className="max-[760px]:hidden"
                    />
                    Compact
                  </Button>
                )}
              {!isRunning && (
                <Button
                  type="button"
                  size="icon-sm"
                  variant={loopEditing ? "secondary" : "ghost"}
                  aria-label="Loop prompts"
                  aria-pressed={loopEditing}
                  title={loopEditing ? "Back to message" : "Loop prompts"}
                  disabled={!canLoop}
                  onClick={() =>
                    loopEditing ? closeLoop() : setLoopOpen(true)
                  }
                >
                  <Repeat2 aria-hidden="true" />
                </Button>
              )}
              {isRunning && (
                <Button
                  id={loop ? "stop-loop" : undefined}
                  type="button"
                  // Stop owns the primary slot unless a follow-up is ready to queue.
                  variant={loop || !hasText ? "default" : "secondary"}
                  size={loop ? "sm" : "icon-sm"}
                  aria-label={
                    state.stopping ? "Stopping" : loop ? "Stop loop" : "Stop"
                  }
                  title={loop ? "Stop the loop" : "Stop the current run"}
                  disabled={state.stopping}
                  onClick={() => void pi.stopRun()}
                >
                  {state.stopping ? (
                    <LoaderCircle
                      aria-hidden="true"
                      className="motion-safe:animate-spin"
                    />
                  ) : (
                    <Square
                      aria-hidden="true"
                      className="size-2.5 rounded-[2px] fill-current"
                    />
                  )}
                  {loop && (state.stopping ? "Stopping…" : "Stop loop")}
                </Button>
              )}
              {loopEditing ? (
                <Button
                  type="submit"
                  size="sm"
                  aria-keyshortcuts="Control+Enter"
                  title={
                    loopStartHint(state.loopPlan) ?? "Start loop (Ctrl+Enter)"
                  }
                  disabled={!canStartLoop}
                >
                  <Repeat2 aria-hidden="true" /> Start loop
                </Button>
              ) : (
                (!isRunning || (!loop && hasText)) && (
                  <Button
                    type="submit"
                    size={isRunning ? "sm" : "icon-sm"}
                    aria-label={isRunning && !loop ? "Queue follow-up" : "Send"}
                    title={
                      isRunning && !loop
                        ? "Queue follow-up (Enter)"
                        : "Send (Enter)"
                    }
                    disabled={!canSend}
                  >
                    {isRunning && !loop ? (
                      "Queue"
                    ) : (
                      <ArrowUp aria-hidden="true" />
                    )}
                  </Button>
                )
              )}
            </div>
          </div>
        </div>
      </form>
    </footer>
  );
}
