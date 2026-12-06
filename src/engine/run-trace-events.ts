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
import { identifier, meta, number, usage } from "./run-trace-store";

let engineStartedAt: number | undefined;

/** Marks the start of a new engine process, to time it until ready. */
export function markTraceEngineStarting(): void {
  engineStartedAt = Date.now();
}

function recordStream(
  trace: Trace,
  update: Record<string, unknown>,
  now: number,
) {
  const run = trace.run;
  if (!run) return;
  if (run.meta?.firstTokenMs === undefined)
    withMeta(trace, run, { firstTokenMs: elapsed(run.startedAt, now) });
  const attempt = trace.attempt ?? startModel(trace, undefined, now);
  if (attempt.meta?.firstTokenMs === undefined)
    withMeta(trace, attempt, {
      firstTokenMs: elapsed(attempt.startedAt, now),
    });
  switch (update.type) {
    case "text_delta":
      if (typeof update.delta !== "string" || !update.delta) return;
      if (trace.run?.firstTextMs === undefined && trace.run)
        replace(trace, trace.run, {
          firstTextMs: elapsed(trace.run.startedAt, now),
        });
      if (trace.attempt && trace.attempt.firstTextMs === undefined)
        replace(trace, trace.attempt, {
          firstTextMs: elapsed(trace.attempt.startedAt, now),
        });
      return;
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
) {
  if (!trace.run) return;
  if (event.type === "message_update") {
    const update = record(event.assistantMessageEvent);
    if (update) recordStream(trace, update, now);
    return;
  }
  const message = record(event.message);
  if (message?.role !== "assistant") return;
  if (event.type === "message_start") {
    if (trace.attempt) finish(trace, trace.attempt, "aborted", now);
    startModel(trace, message, now);
    return;
  }
  const attempt = trace.attempt ?? startModel(trace, message, now);
  const model = identifier(message.model) ?? attempt.model;
  const status =
    message.stopReason === "error"
      ? "error"
      : message.stopReason === "aborted"
        ? "aborted"
        : "completed";
  const row = finish(trace, attempt, status, now, {
    name: model ?? attempt.name,
    model,
    provider: identifier(message.provider) ?? attempt.provider,
    usage: usage(message.usage),
  });
  withMeta(trace, row, {
    stopReason: message.stopReason,
    rawStopReason: message.rawStopReason,
    responseModel: message.responseModel,
    api: message.api,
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
        name: identifier(event.toolName) ?? "Tool",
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
    finish(trace, started, status, now, {
      ...fields,
      ...(durationMs !== undefined && { durationMs }),
    });
    trace.tools.delete(id);
    trace.toolUpdates.delete(id);
  } else {
    add(trace, {
      kind: "tool",
      name: identifier(event.toolName) ?? "Tool",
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
      const startup =
        engineStartedAt === undefined
          ? undefined
          : elapsed(engineStartedAt, now);
      engineStartedAt = undefined;
      point(trace, "Engine ready", now, "completed", {}, startup);
      return;
    }
    case "host_engine_restarted":
      closeRun(trace, "aborted", now);
      point(trace, "Engine restarted", now);
      return;
    case "host_token_usage":
      if (trace.run)
        withMeta(trace, trace.run, {
          sessionTokens: event.tokens,
          contextTokens: event.contextTokens,
        });
      return;
  }
  const status =
    trace.run || event.type === "host_error" ? "error" : "completed";
  closeRun(trace, status, now);
  point(
    trace,
    event.type === "host_error" ? "Engine error" : "Engine disconnected",
    now,
    status,
    { errorCategory: errorCategory(event.message ?? event.error) },
  );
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
    source: event.source,
    reason: event.reason,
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
) {
  if (event.command === "prompt" && trace.run) {
    if (event.success === false) {
      closeRun(trace, "error", now);
      point(trace, "Prompt rejected", now, "error", {
        errorCategory: errorCategory(event.error),
      });
    } else if (
      event.success === true &&
      record(event.data)?.disposition === "handled"
    )
      closeRun(trace, "completed", now);
    return;
  }
  if (event.success === false)
    point(trace, "Command failed", now, "error", {
      command: event.command,
      errorCategory: errorCategory(event.error),
    });
}

function basename(value: unknown) {
  return typeof value === "string" ? value.split(/[\\/]/).pop() : undefined;
}

/** Applies one Pi event to a session trace. */
export function applyTraceEvent(
  trace: Trace,
  event: Record<string, unknown>,
  now: number,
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
      recordMessage(trace, event, now);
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
      point(trace, "Extension entry added", now, "completed", {
        entryType: record(event.entry)?.type,
      });
      break;
    case "extension_error":
      point(trace, "Extension error", now, "error", {
        extension: basename(event.extensionPath),
        hook: event.event,
        errorCategory: errorCategory(event.error),
      });
      break;
    case "response":
      recordResponse(trace, event, now);
      break;
  }
}
