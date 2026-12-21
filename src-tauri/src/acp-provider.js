import {
  collapseSystemMessages,
  createAssistantMessageEventStream,
  getCurrentSystemPrompt,
  getCurrentTools,
} from "@earendil-works/pi-ai";
import { AcpConnection } from "./acp-connection.js";
import { AcpSession } from "./acp-session.js";
import { AcpToolServer } from "./acp-tool-server.js";
import { advertiseTools, fingerprint, firstPrompt, promptContent, toolResult, transcriptReplayReason } from "./acp-transcript.js";
import { applyTurnUsage, tokenCount } from "./acp-usage.js";

const stopReasons = { end_turn: "stop", max_tokens: "length", max_turn_requests: "length", cancelled: "aborted" };

// Turns an ACP agent into a Pi model provider. Pi keeps the agent loop, tools, compaction,
// and transcript; the agent answers turns and asks Pi to run tools over MCP.
//
// `agent` describes one agent:
//   launch(signal)            resolves to { command, args, env }; may wait for an install
//   stale()                   optional: true when the running agent must restart, such as for a new token
//   sessionMeta(request)      extra `_meta` for session/new
//   configure(connection, sessionId, request)  optional setup after session/new
//   toolCallName(name)        optional provider-facing tool name for instructions and replay
//   checkAvailability(request)  optional local check before opening or prompting a session
//   usageNotice(text)         optional recognizer for a standalone quota banner
//   promptError(error, request, notice)  optional normalization of a terminal prompt error
//   failure(error, stderr)    a plain-language message for a failure
export function createAcpProvider(agent) {
  const toolServer = new AcpToolServer();
  const state = { connection: null, starting: null, session: null, signature: "", seen: [], busy: false };

  async function connect(signal) {
    if (state.connection && !state.connection.closed && agent.stale?.()) {
      state.session?.close();
      state.session = null;
      state.connection.close();
    }
    if (state.connection && !state.connection.closed) return state.connection;
    state.starting ??= (async () => {
      await toolServer.start();
      signal?.throwIfAborted();
      const { command, args, env } = await agent.launch(signal);
      signal?.throwIfAborted();
      const connection = new AcpConnection({ command, args, env, cwd: process.cwd() });
      try {
        const info = await connection.duringStartup(signal, () => connection.initialize());
        if (!info?.agentCapabilities?.mcpCapabilities?.http) {
          throw new Error(`${agent.name} can't use ARMETIQ's tools. Update it and try again.`);
        }
      } catch (error) {
        connection.close();
        throw error;
      }
      state.connection = connection;
      return connection;
    })().finally(() => { state.starting = null; });
    return state.starting;
  }

  async function open(request, signal, shared = false) {
    const { messages } = request;
    const connection = await connect(signal);
    signal?.throwIfAborted();
    const session = new AcpSession({ connection, tools: request.tools, toolServer });
    const capabilities = connection.info.agentCapabilities;
    const takesSystemPrompt = Boolean(capabilities?.sessionCapabilities?.systemPrompt);
    const system = agent.systemPrompt?.(request) ?? advertiseTools(request.system, request.tools, agent.toolCallName);
    try {
      await connection.duringStartup(signal, async () => {
        await session.open({
          cwd: process.cwd(),
          ...(takesSystemPrompt && system
            ? { systemPrompt: { mode: "override", content: [{ type: "text", text: system }] } }
            : {}),
          _meta: agent.sessionMeta?.(request),
        });
        await agent.configure?.(connection, session.sessionId, request);
      });
      // Record what was sent, not what the mutable transcript contains after relay.
      const seen = shared ? messages.map(fingerprint) : null;
      session.prompt(firstPrompt(messages, takesSystemPrompt ? "" : system, capabilities?.promptCapabilities?.image, agent.toolCallName));
      return { session, seen };
    } catch (error) {
      session.close();
      throw error;
    }
  }

  function continuationReason(current, signature, messages, users, results) {
    if (!current) return "initial";
    if (current.connection.closed) return "connection-closed";
    if (current.closed) return "session-closed";
    if (agent.stale?.()) return "agent-stale";
    if (state.signature !== signature) return "request-changed";
    const replay = transcriptReplayReason(state.seen, messages, users.length + results.size);
    if (replay) return replay;
    if (!current.answers(results)) return "tool-results-mismatch";
    // A new prompt can only start once the agent's turn has ended.
    if (users.length && (current.prompting || current.expected.size > 0)) return "turn-in-progress";
    return "continued";
  }

  async function prepare(request, signal, usage) {
    const { messages } = request;
    const signature = JSON.stringify([request.model, request.effort, request.system, request.tools, request.fastMode]);
    const current = state.session;
    const added = messages.slice(state.seen.length);
    const results = new Set(added.filter((message) => message.role === "toolResult").map((message) => message.toolCallId));
    const users = added.filter((message) => message.role === "user");
    usage.armetiqContinuation = continuationReason(current, signature, messages, users, results);
    if (usage.armetiqContinuation === "continued") {
      // Reuse the prefix just validated against this request, not message identities.
      const seen = state.seen.concat(added.map(fingerprint));
      for (const message of added) {
        if (message.role === "toolResult") current.answer(message.toolCallId, toolResult(message));
      }
      const acceptsImages = current.connection.info.agentCapabilities?.promptCapabilities?.image;
      if (users.length) current.prompt(users.flatMap((message) => promptContent(message.content, acceptsImages)));
      return { session: current, seen };
    }
    current?.close();
    state.session = null;
    const lease = await open(request, signal, true);
    state.session = lease.session;
    state.signature = signature;
    return lease;
  }

  function streamSimple(requestModel, context, options) {
    const stream = createAssistantMessageEventStream();
    const output = {
      role: "assistant",
      content: [],
      api: requestModel.api,
      provider: requestModel.provider,
      model: requestModel.id,
      usage: {
        input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        armetiqTurnUsage: null, armetiqContinuation: "not-attempted",
      },
      stopReason: "pending",
      timestamp: Date.now(),
    };
    void (async () => {
      let lease;
      let ownsTurn = false;
      const abort = () => lease?.session.close();
      try {
        options?.signal?.throwIfAborted();
        const transcript = collapseSystemMessages(context);
        const request = {
          model: requestModel.id,
          effort: agent.efforts?.[options?.reasoning],
          system: getCurrentSystemPrompt(transcript.messages) ?? "",
          tools: getCurrentTools(transcript.messages).map(agent.describeTool ?? ((tool) => tool)),
          messages: transcript.messages.filter((message) => message.role !== "system"),
        };
        const payload = (await options?.onPayload?.(request, requestModel)) ?? request;
        options?.signal?.throwIfAborted();
        agent.checkAvailability?.(payload);
        // Summaries and cache probes can run while Claude is waiting for a tool result.
        const isolatedReason = state.busy ? "busy" : options?.cacheRetention === "none" ? "cache-disabled"
          : options?.disableContinuation ? "continuation-disabled" : null;
        ownsTurn = isolatedReason === null;
        if (ownsTurn) {
          state.busy = true;
          lease = await prepare(payload, options?.signal, output.usage);
        } else {
          output.usage.armetiqContinuation = isolatedReason;
          lease = await open(payload, options?.signal);
        }
        options?.signal?.addEventListener("abort", abort, { once: true });
        options?.signal?.throwIfAborted();
        stream.push({ type: "start", partial: output });
        await relay(lease.session, payload, output, stream, requestModel.contextWindow);
        if (lease.seen) {
          lease.seen.push(fingerprint(output));
          state.seen = lease.seen;
        } else lease.session.close();
        stream.push({ type: "done", reason: output.stopReason, message: output });
      } catch (error) {
        // A failed session cannot be trusted to match the transcript, so the next turn replays it.
        lease?.session.close();
        output.stopReason = options?.signal?.aborted ? "aborted" : "error";
        output.errorMessage = options?.signal?.aborted
          ? "Request was aborted"
          : agent.failure(error, state.connection?.stderr ?? "");
        if (output.stopReason === "error" && error?.armetiqQuota) output.armetiqQuota = error.armetiqQuota;
        stream.push({ type: "error", reason: output.stopReason, error: output });
      } finally {
        options?.signal?.removeEventListener("abort", abort);
        if (ownsTurn) state.busy = false;
        stream.end();
      }
    })();
    return stream;
  }

  async function relay(session, request, output, stream, contextWindow) {
    const push = (type, index, extra = {}) => stream.push({ type, contentIndex: index, partial: output, ...extra });
    let open = null;
    const finish = () => {
      if (!open) return;
      push(open.type === "text" ? "text_end" : "thinking_end", output.content.length - 1, {
        content: open.type === "text" ? open.text : open.thinking,
      });
      open = null;
    };
    const append = (type, text) => {
      if (open?.type !== type) {
        finish();
        open = type === "text" ? { type, text: "" } : { type, thinking: "" };
        output.content.push(open);
        push(type === "text" ? "text_start" : "thinking_start", output.content.length - 1);
      }
      if (type === "text") open.text += text;
      else open.thinking += text;
      push(type === "text" ? "text_delta" : "thinking_delta", output.content.length - 1, { delta: text });
    };
    // A quota banner can arrive both as chat text and as a failed prompt. Hold it
    // until the outcome is known so a successful answer quoting it stays intact.
    const notices = [];
    const flushNotices = () => {
      for (const text of notices.splice(0)) append("text", text);
    };
    for (;;) {
      const event = await session.events.next();
      if (event.type === "closed") throw new Error("closed");
      if (event.type === "error") {
        finish();
        throw agent.promptError?.(event.error, request, notices[0]?.trim()) ?? event.error;
      }
      if (event.type === "update") {
        const { update } = event;
        const text = update.content?.type === "text" ? update.content.text : "";
        if (update.sessionUpdate === "agent_message_chunk" && text) {
          if (agent.usageNotice?.(text)) notices.push(text);
          else {
            flushNotices();
            append("text", text);
          }
        } else if (update.sessionUpdate === "agent_thought_chunk" && text) {
          flushNotices();
          append("thinking", text);
        } else if (update.sessionUpdate === "usage_update") {
          // ACP's used is this reply's context occupancy, which Pi reads for the context count.
          // The turn's token breakdown arrives separately with the prompt result.
          output.usage.totalTokens = tokenCount(update.used);
        }
        continue;
      }
      if (event.type === "tools") {
        await session.inputsReady();
        const calls = session.takeToolCalls();
        if (!calls.length) continue; // The previous batch already reported these calls.
        output.usage.armetiqIntermediate = true;
        flushNotices();
        finish();
        for (const call of calls) {
          const block = { type: "toolCall", id: call.id, name: call.name, arguments: call.arguments };
          output.content.push(block);
          const index = output.content.length - 1;
          push("toolcall_start", index);
          push("toolcall_delta", index, { delta: JSON.stringify(call.arguments) });
          push("toolcall_end", index, { toolCall: block });
        }
        output.stopReason = "toolUse";
        return;
      }
      flushNotices();
      finish();
      const { stopReason } = event.result ?? {};
      if (stopReason === "refusal") throw new Error(`${agent.name} declined this request.`);
      output.stopReason = stopReasons[stopReason] ?? "stop";
      applyTurnUsage(output.usage, event.result?.usage, contextWindow);
      return;
    }
  }

  function close() {
    state.session?.close();
    state.connection?.close();
    toolServer.close();
  }

  return { streamSimple, close };
}
