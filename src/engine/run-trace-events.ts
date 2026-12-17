import { record } from "./pi-events";
import {
  add,
  addMeta,
  closeRun,
  elapsed,
  errorCategory,
  finish,
  point,
  replace,
  startModel,
  startRun,
  type Trace,
  withMeta,
} from "./run-trace-rows";
import {
  acpMeta,
  label,
  meta,
  modelUsage,
  number,
  usage,
  uuid,
} from "./run-trace-store";
import { interruptWorkers, recordWorker } from "./run-trace-workers";

function interruptEngine(
  trace: Trace,
  status: "error" | "aborted",
  now: number,
) {
  closeRun(trace, status, now);
  if (trace.compaction) {
    finish(trace, trace.compaction, status, now);
    trace.compaction = undefined;
  }
  interruptWorkers(trace, now);
}

/** The native ID changes only when the engine changes, not when it replays history. */
export function observeEngine(trace: Trace, value: unknown, now: number) {
  const engineId = uuid(value);
  if (!engineId || engineId === trace.engineId) return;
  if (trace.engineId) interruptEngine(trace, "aborted", now);
  trace.engineId = engineId;
  if (trace.run && !trace.run.engineId) replace(trace, trace.run, { engineId });
}

function recordVisibleText(trace: Trace, now: number) {
  for (const row of [
    trace.run,
    trace.attemptStartKnown ? trace.attempt : undefined,
  ])
    if (row && row.firstVisibleTextMs === undefined)
      replace(trace, row, { firstVisibleTextMs: elapsed(row.startedAt, now) });
}

function recordStream(
  trace: Trace,
  update: Record<string, unknown>,
  now: number,
) {
  const run = trace.run;
  if (!run) return;
  const attempt = trace.attempt ?? startModel(trace, undefined, now, true);
  if (
    (update.type === "text_delta" ||
      update.type === "thinking_delta" ||
      update.type === "toolcall_delta") &&
    typeof update.delta === "string" &&
    update.delta.length
  ) {
    for (const row of [run, trace.attemptStartKnown ? attempt : undefined])
      if (row && row.meta?.firstStreamUpdateMs === undefined)
        withMeta(trace, row, {
          firstStreamUpdateMs: elapsed(row.startedAt, now),
        });
  }
  switch (update.type) {
    case "thinking_start":
      trace.thinkingStartedAt = now;
      return;
    case "thinking_end":
      if (trace.attempt && trace.thinkingStartedAt !== undefined) {
        const row = addMeta(
          trace,
          trace.attempt,
          "thinkingMs",
          elapsed(trace.thinkingStartedAt, now),
        );
        addMeta(trace, row, "thinkingBlocks", 1);
      }
      trace.thinkingStartedAt = undefined;
      return;
    case "toolcall_start":
      trace.toolCallStartedAt = now;
      return;
    case "toolcall_end":
      if (trace.attempt) {
        const row = addMeta(trace, trace.attempt, "toolCalls", 1);
        if (trace.toolCallStartedAt !== undefined)
          addMeta(
            trace,
            row,
            "toolCallWritingMs",
            elapsed(trace.toolCallStartedAt, now),
          );
      }
      trace.toolCallStartedAt = undefined;
      return;
  }
}

function recordMessage(
  trace: Trace,
  event: Record<string, unknown>,
  now: number,
  visibleText: boolean,
) {
  if (!trace.run || event.replayed === true) return;
  if (event.type === "message_update") {
    const update = record(event.assistantMessageEvent);
    if (update) recordStream(trace, update, now);
    if (visibleText) recordVisibleText(trace, now);
    return;
  }
  const message = record(event.message);
  if (message?.role !== "assistant") return;
  if (event.type === "message_start") {
    if (trace.attempt) finish(trace, trace.attempt, "aborted", now);
    startModel(trace, message, now);
    return;
  }
  if (!trace.attempt) startModel(trace, message, now, true);
  if (visibleText) recordVisibleText(trace, now);
  const attempt = trace.attempt;
  if (!attempt) return;
  const model = label(message.model, true) ?? attempt.model;
  const status =
    message.stopReason === "error"
      ? "error"
      : message.stopReason === "aborted"
        ? "aborted"
        : "completed";
  const row = finish(trace, attempt, status, now, {
    name: model ?? attempt.name,
    model,
    provider: label(message.provider) ?? attempt.provider,
    usage: modelUsage(message.usage),
  });
  withMeta(trace, row, {
    ...acpMeta(message.usage),
    stopReason: message.stopReason,
    responseModel: message.responseModel,
    thinkingLevel: message.thinkingLevel,
    providerThinkingLevel: message.providerThinkingLevel,
    errorCategory: errorCategory(message.errorMessage),
  });
  trace.attempt = undefined;
  trace.lastModelStatus = status;
  if (status === "error")
    point(trace, "Model response failed", now, status, {
      errorCategory: errorCategory(message.errorMessage),
    });
}

function recordTool(trace: Trace, event: Record<string, unknown>, now: number) {
  const id = event.toolCallId;
  if (!trace.run || typeof id !== "string" || id.length > 256) return;
  const started = trace.tools.get(id);
  if (event.type === "tool_execution_start") {
    if (started) return;
    trace.tools.set(
      id,
      add(trace, {
        kind: "tool",
        name: label(event.toolName) ?? "Tool",
        startedAt: now,
        status: "running",
      }),
    );
    return;
  }
  if (event.type === "tool_execution_update") {
    trace.toolUpdates.set(id, (trace.toolUpdates.get(id) ?? 0) + 1);
    return;
  }
  const status = event.isError === true ? "error" : "completed";
  const durationMs = number(event.durationMs);
  const updates = trace.toolUpdates.get(id);
  const fields = {
    usage: usage(record(event.result)?.usage),
    meta: meta({ updates, durationMeasured: durationMs !== undefined }),
  };
  if (started) {
    if (
      !event.isError &&
      (started.name === "subagent" || started.name === "repo_work")
    ) {
      trace.workerTools.set(id, started);
    }
    finish(trace, started, status, now, {
      ...fields,
      ...(durationMs !== undefined && { durationMs }),
    });
    trace.tools.delete(id);
    trace.toolUpdates.delete(id);
  } else {
    add(trace, {
      kind: "tool",
      name: label(event.toolName) ?? "Tool",
      startedAt: now,
      status,
      durationMs,
      ...fields,
    });
  }
}

function recordCompaction(
  trace: Trace,
  event: Record<string, unknown>,
  now: number,
) {
  if (event.type === "compaction_start") {
    if (trace.compaction) finish(trace, trace.compaction, "aborted", now);
    trace.compaction = add(trace, {
      kind: "lifecycle",
      name: "Compaction",
      startedAt: now,
      status: "running",
      meta: meta({ reason: event.reason }),
    });
    return;
  }
  const status =
    event.aborted === true ? "aborted" : event.result ? "completed" : "error";
  const result = record(event.result);
  const details = {
    reason: event.reason,
    tokensBefore: result?.tokensBefore,
    tokensAfter: result?.estimatedTokensAfter,
    willRetry: event.willRetry,
    errorCategory: errorCategory(event.errorMessage),
  };
  const row = trace.compaction ?? point(trace, "Compaction", now, "completed");
  const done = finish(trace, row, status, now, {
    kind: status === "error" ? "error" : "lifecycle",
    name: status === "error" ? "Compaction failed" : "Compaction",
    usage: usage(result?.usage),
  });
  withMeta(trace, done, details);
  trace.compaction = undefined;
}

function recordHost(trace: Trace, event: Record<string, unknown>, now: number) {
  switch (event.type) {
    case "host_ready": {
      const startup = number(event.startupMs);
      point(
        trace,
        "Engine ready",
        now - (startup ?? 0),
        "completed",
        undefined,
        startup,
      );
      return;
    }
    case "host_engine_restarted": {
      interruptEngine(trace, "aborted", now);
      const row = point(trace, "Engine restarted", now);
      replace(trace, row, { previousEngineId: uuid(event.previousEngineId) });
      return;
    }
    case "host_token_usage":
      if (trace.run)
        withMeta(trace, trace.run, {
          sessionTokens: event.tokens,
          contextTokens: event.contextTokens,
        });
      return;
  }
  const status =
    trace.run || trace.compaction || event.type === "host_error"
      ? "error"
      : "completed";
  point(
    trace,
    event.type === "host_error" ? "Engine error" : "Engine disconnected",
    now,
    status,
    { errorCategory: errorCategory(event.message ?? event.error) },
  );
  interruptEngine(trace, "error", now);
}

const retryNames: Record<string, string> = {
  auto_retry_start: "Retry scheduled",
  auto_retry_end: "Retry finished",
  summarization_retry_scheduled: "Summary retry scheduled",
  summarization_retry_attempt_start: "Summary retry started",
  summarization_retry_finished: "Summary retry finished",
};

function recordRetry(
  trace: Trace,
  event: Record<string, unknown>,
  now: number,
) {
  const details = {
    attempt: event.attempt,
    maxAttempts: event.maxAttempts,
    delayMs: event.delayMs,
    errorCategory: errorCategory(event.errorMessage ?? event.finalError),
  };
  const failed = event.success === false;
  const name =
    typeof event.type === "string" ? retryNames[event.type] : undefined;
  if (!name) return;
  point(
    trace,
    failed ? "Retry failed" : name,
    now,
    failed ? "error" : "completed",
    details,
    number(event.delayMs),
  );
}

function recordResponse(
  trace: Trace,
  event: Record<string, unknown>,
  now: number,
  handledPromptStatus: "error" | "completed" | undefined,
) {
  if (event.command === "prompt" && trace.run) {
    const handled =
      event.success === true && record(event.data)?.disposition === "handled";
    if (
      event.success === false ||
      (handled && handledPromptStatus === "error")
    ) {
      point(trace, "Prompt rejected", now, "error", {
        errorCategory: errorCategory(event.error),
      });
      closeRun(trace, "error", now);
    } else if (handled && handledPromptStatus === "completed")
      closeRun(trace, "completed", now);
    return;
  }
  if (event.success === false) {
    if (event.command === "abort") trace.stopRequestedAt = undefined;
    point(trace, "Command failed", now, "error", {
      command: event.command,
      errorCategory: errorCategory(event.error),
    });
  }
}

/** Applies one Pi event to a session trace. */
export function applyTraceEvent(
  trace: Trace,
  event: Record<string, unknown>,
  now: number,
  visibleText = false,
  handledPromptStatus?: "error" | "completed",
): void {
  switch (event.type) {
    case "agent_start":
      if (!trace.run) startRun(trace, now);
      point(trace, "Agent started", now);
      break;
    case "agent_end":
      if (trace.run)
        point(
          trace,
          event.willRetry === true
            ? "Agent ended; retry pending"
            : "Agent ended",
          now,
        );
      break;
    case "agent_settled":
      if (trace.run)
        closeRun(
          trace,
          event.aborted === true
            ? "aborted"
            : (trace.lastModelStatus ?? "completed"),
          now,
        );
      break;
    case "turn_start":
      if (trace.run) trace.turnStartedAt = now;
      break;
    case "turn_end":
      if (trace.run) addMeta(trace, trace.run, "turns", 1);
      break;
    case "message_start":
    case "message_update":
    case "message_end":
      recordMessage(trace, event, now, visibleText);
      break;
    case "tool_execution_start":
    case "tool_execution_update":
    case "tool_execution_end":
      recordTool(trace, event, now);
      break;
    case "host_ready":
    case "host_engine_restarted":
    case "host_token_usage":
    case "host_exit":
    case "host_error":
      recordHost(trace, event, now);
      break;
    case "auto_retry_start":
    case "auto_retry_end":
    case "summarization_retry_scheduled":
    case "summarization_retry_attempt_start":
    case "summarization_retry_finished":
      recordRetry(trace, event, now);
      break;
    case "compaction_start":
    case "compaction_end":
      recordCompaction(trace, event, now);
      break;
    case "queue_update":
      point(trace, "Queue changed", now, "completed", {
        steering: Array.isArray(event.steering) ? event.steering.length : 0,
        followUp: Array.isArray(event.followUp) ? event.followUp.length : 0,
      });
      break;
    case "thinking_level_changed":
      point(trace, "Thinking level changed", now, "completed", {
        level: event.level,
      });
      break;
    case "session_info_changed":
      point(trace, "Session renamed", now);
      break;
    case "entry_appended":
      point(trace, "Extension entry added", now);
      break;
    case "extension_error":
      point(trace, "Extension error", now, "error", {
        errorCategory: errorCategory(event.error),
      });
      break;
    case "extension_ui_request":
      recordWorker(trace, event, now);
      break;
    case "response":
      recordResponse(trace, event, now, handledPromptStatus);
      break;
  }
}
