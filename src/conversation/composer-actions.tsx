import {
  ArrowUp,
  ListCollapse,
  LoaderCircle,
  Repeat2,
  Square,
} from "lucide-react";
import { Button } from "../components/ui/button";
import { HoverCard } from "../components/ui/hover-card";
import type { usePiWorkspace } from "../engine/use-pi-workspace";
import { ContextMeter } from "./context-meter";
import { loopStartHint } from "./iterative-prompt-panel";
import { agentTime, formatDuration, useRunClock } from "./reply-stats";

// Pi keeps the latest 20k tokens by default, so a smaller context has nothing to compact.
const MIN_COMPACT_TOKENS = 20_000;

/** Usage, compaction, loop, stop and send controls at the end of the composer. */
export function ComposerActions({
  pi,
  canMessage,
  canSend,
  canLoop,
  loopEditing,
  canStartLoop,
  hasContent,
  modifiedEnter,
  onToggleLoop,
}: {
  pi: ReturnType<typeof usePiWorkspace>;
  canMessage: boolean;
  canSend: boolean;
  canLoop: boolean;
  loopEditing: boolean;
  canStartLoop: boolean;
  hasContent: boolean;
  modifiedEnter: boolean;
  onToggleLoop: () => void;
}) {
  const { state } = pi;
  const { contextTokens, sessionTokens } = state;
  const contextWindow = state.modelSettings?.activeContextWindow ?? null;
  const isRunning = state.run !== null;
  const loop = state.run?.loop;
  const sendKey = modifiedEnter ? "Ctrl+Enter" : "Enter";
  const total = agentTime(state.items, useRunClock(isRunning));
  const sendKeys = modifiedEnter ? "Control+Enter Meta+Enter" : "Enter";
  return (
    <div className="ml-auto flex shrink-0 items-center justify-end gap-1">
      {((contextTokens ?? contextWindow ?? sessionTokens) !== null ||
        total >= 1000) && (
        <ContextMeter
          contextTokens={contextTokens}
          contextWindow={contextWindow}
          sessionTokens={sessionTokens}
          agentTime={total >= 1000 ? formatDuration(total) : undefined}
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
              className="max-[760px]:px-2"
              disabled={!canMessage || Boolean(state.steeringId)}
              onClick={() => void pi.summarize()}
            >
              <ListCollapse aria-hidden="true" />
              <span className="max-[760px]:sr-only">Compact</span>
            </Button>
          </HoverCard>
        )}
      {!isRunning && (
        <HoverCard
          content={loopEditing ? "Back to message" : "Loop prompts"}
          side="top"
        >
          <Button
            type="button"
            size="icon-sm"
            variant={loopEditing ? "secondary" : "ghost"}
            aria-label="Loop prompts"
            aria-pressed={loopEditing}
            disabled={!canLoop}
            onClick={onToggleLoop}
          >
            <Repeat2 aria-hidden="true" />
          </Button>
        </HoverCard>
      )}
      {isRunning && (
        <HoverCard
          content={loop ? undefined : "Stop the current run"}
          side="top"
          align="end"
        >
          <Button
            id={loop ? "stop-loop" : undefined}
            type="button"
            // Stop owns the primary slot unless a follow-up is ready to queue.
            variant={loop || !hasContent ? "default" : "secondary"}
            size={loop ? "sm" : "icon-sm"}
            aria-label={
              state.stopping ? "Stopping" : loop ? "Stop loop" : "Stop"
            }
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
        </HoverCard>
      )}
      {loopEditing ? (
        <HoverCard
          content={loopStartHint(state.loopPlan) ?? "Start loop (Ctrl+Enter)"}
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
        (!isRunning || (!loop && hasContent)) &&
        (isRunning && !loop ? (
          <HoverCard
            content={`Queue follow-up (${sendKey})`}
            side="top"
            align="end"
          >
            <Button
              type="submit"
              size="sm"
              aria-label="Queue follow-up"
              aria-keyshortcuts={sendKeys}
              disabled={!canSend}
            >
              Queue
            </Button>
          </HoverCard>
        ) : (
          <HoverCard content={`Send (${sendKey})`} side="top" align="end">
            <Button
              type="submit"
              size="icon-sm"
              aria-label="Send"
              aria-keyshortcuts={sendKeys}
              disabled={!canSend}
            >
              <ArrowUp aria-hidden="true" />
            </Button>
          </HoverCard>
        ))
      )}
    </div>
  );
}
