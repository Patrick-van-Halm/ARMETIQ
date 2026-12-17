import { checkpointType } from "./stack-task-state.js";
import { redactTranscriptValue, registerTranscriptRedaction } from "./transcript-redaction.js";

const notice = "armetiq-history:";
// Leave room in the host's 8 MiB record limit for the outer RPC notification.
const maxBatchBytes = 6 * 1024 * 1024;

function encodedBytes(json) {
  // The notification embeds JSON as a string, so count its escaped UTF-8 bytes.
  return Buffer.byteLength(JSON.stringify(json)) - 2;
}

function* replayMessages(manager) {
  yield* manager.buildSessionProjection().messages;
  if (!manager.getBranch) return;
  const latest = new Map();
  for (const { type, customType, data } of manager.getBranch()) {
    if (type !== "custom" || customType !== checkpointType || typeof data?.id !== "string") continue;
    latest.delete(data.id);
    latest.set(data.id, { id: data.id, repo: data.repo, status: data.status, task: data.task, result: data.result, pullRequests: data.pullRequests, subagent: data.subagent });
  }
  for (const data of latest.values()) yield { type: "custom", customType: checkpointType, data };
}

export default function (pi) {
  registerTranscriptRedaction(pi);
  pi.on("session_start", async ({ reason }, ctx) => {
    if (reason !== "startup" && reason !== "resume") return;
    const branch = ctx.sessionManager.getBranch();
    const lastReply = branch.findLastIndex(({ type, message }) =>
      type === "message" && message?.role === "assistant" && message.provider && message.model,
    );
    const lastSend = branch.findLastIndex(({ type, message }) => type === "message" && message?.role === "user");
    // A chat returns to the model of its last sent message; a later unsent pick is dropped.
    const selected = (index) => branch.findLastIndex(({ type }, i) => i < index && type === "model_change");
    const lastSelection = selected(lastSend === -1 ? branch.length : lastSend);
    if (lastSelection !== -1 && (lastSelection > lastReply ||
        ctx.modelRegistry.find(branch[lastSelection].provider, branch[lastSelection].modelId)?.api === "pi-virtual")) {
      // Pi may have picked a fallback before the credential vault was available.
      const { provider, modelId } = branch[lastSelection];
      if (ctx.model?.provider !== provider || ctx.model.id !== modelId) {
        const model = ctx.modelRegistry.find(provider, modelId);
        if (model) await pi.setModel(model);
      }
      return;
    }
    // A routed response names the physical model, not the selected virtual model.
    const unsentPick = branch.some(({ type }, i) => i > lastSend && type === "model_change");
    if (lastReply === -1 || (ctx.model?.api === "pi-virtual" && !unsentPick)) return;

    const newer = branch.slice(lastReply + 1, Math.max(lastSend, lastReply + 1));
    const { provider, model, thinkingLevel } = branch[lastReply].message;
    if (ctx.model?.provider !== provider || ctx.model.id !== model) {
      const previous = ctx.modelRegistry.find(provider, model);
      if (!previous || !await pi.setModel(previous)) return;
    }
    if (typeof thinkingLevel === "string" && thinkingLevel !== pi.getThinkingLevel() &&
        !newer.some(({ type }) => type === "thinking_level_change")) {
      pi.setThinkingLevel(thinkingLevel);
    }
  });

  let assistant;
  pi.on("message_update", (event) => {
    if (event.message.role === "assistant") assistant = event.message;
  });
  pi.on("message_end", (event) => {
    if (event.message.role === "assistant") assistant = undefined;
  });
  pi.on("agent_settled", () => { assistant = undefined; });

  pi.registerCommand("armetiq-history", {
    description: "Replay session history to ARMETIQ",
    handler(requestId, ctx) {
      if (!/^armetiq-history-[0-9a-f-]{36}$/.test(requestId)) return;
      const send = (body) => ctx.ui.notify(`${notice}${requestId}:${body}`, "info");
      send("[]");
      let batch = [];
      let bytes = 2;
      const flush = () => {
        if (batch.length) send(`[${batch.join(",")}]`);
        batch = [];
        bytes = 2;
      };
      for (const message of replayMessages(ctx.sessionManager)) {
        const checkpoint = message.customType === checkpointType && message.type === "custom";
        const workerReport = message.customType === "armetiq-subagent";
        let json = JSON.stringify(checkpoint || workerReport || message.role === "toolResult" ? redactTranscriptValue(message) : message);
        let size = encodedBytes(json);
        if (size + 2 > maxBatchBytes) {
          if (checkpoint) {
            const { id, repo, status } = message.data;
            json = JSON.stringify(redactTranscriptValue({ type: "custom", customType: checkpointType, data: { id, repo, status } }));
            if (encodedBytes(json) + 2 > maxBatchBytes) continue;
          } else {
            json = JSON.stringify({
              role: message.role,
              timestamp: message.timestamp,
              content: [{ type: "text", text: "[Message too large to display.]" }],
            });
          }
          size = encodedBytes(json);
        }
        if (bytes + size + 1 > maxBatchBytes) flush();
        batch.push(json);
        bytes += size + 1;
      }
      flush();
      const updates = assistant?.content.flatMap((block, contentIndex) =>
        block.type === "text" && block.text
          ? [{ type: "text_delta", contentIndex, delta: block.text }]
          : [],
      ) ?? [];
      const done = JSON.stringify({ updates });
      send(encodedBytes(done) <= maxBatchBytes ? done : '{"updates":[]}');
    },
  });
}
