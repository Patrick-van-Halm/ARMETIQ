import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";

const title = "armetiq-eval-inference-v1";
const provider = "openai-codex";
const api = "armetiq-eval-inference";
const id = "gpt-6.1-terra";
const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const emptyUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { ...cost, total: 0 } };
const blocks = content => content.filter(block => block.type !== "thinking").map(block =>
  block.type === "text" ? { type: "text", text: block.text } : block.type === "toolCall"
    ? { type: "toolCall", id: block.id, name: block.name, arguments: block.arguments } : block);
const declarations = tools => tools?.map(({ name, description, parameters }) => ({ name, description, parameters }));
function request(context) {
  const messages = context.messages.map(({ role, content, toolsAdded, toolsRemoved, sections, toolCallId, toolName, isError, stopReason }) => ({
    role, content: typeof content === "string" ? content : blocks(content),
    ...(role === "system" ? { toolsAdded: declarations(toolsAdded), toolsRemoved, sections } : {}),
    ...(role === "assistant" ? { stopReason } : {}),
    ...(role === "toolResult" ? { toolCallId, toolName, isError } : {}),
  }));
  if (context.systemPrompt || context.tools?.length) {
    messages.unshift({ role: "system", content: context.systemPrompt ?? "", toolsAdded: declarations(context.tools) });
  }
  return JSON.stringify({ messages });
}

// Sandboxed side: only RPC dialog I/O, with a non-routable provider URL and inert auth.
export default function inference(pi) {
  let ui;
  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode === "rpc") ui = ctx.ui;
  });
  pi.registerProvider(provider, {
    baseUrl: "https://inference.invalid", apiKey: "sandbox-inert", api,
    models: [{ id, name: "GPT-6.1 Terra (host inference)", input: ["text"], reasoning: true,
      contextWindow: 500000, maxTokens: 8192, cost }],
    streamSimple(_model, context, { signal } = {}) {
      const stream = createAssistantMessageEventStream();
      const message = { role: "assistant", provider, api, model: id, timestamp: Date.now(), content: [] };
      async function run() {
        try {
          const response = await ui?.input(title, request(context), { signal, timeout: 125_000 });
          const value = typeof response === "string" && response.length <= 512 * 1024 ? JSON.parse(response) : undefined;
          if (value?.ok !== true) throw new Error("Host inference unavailable.");
          stream.push({ type: "start", partial: { ...message, usage: emptyUsage, stopReason: "stop" } });
          stream.push({ type: "done", reason: value.stopReason,
            message: { ...message, content: value.content, usage: value.usage, stopReason: value.stopReason } });
        } catch {
          const reason = signal?.aborted ? "aborted" : "error";
          stream.push({ type: "error", reason, error: { ...message, usage: emptyUsage, stopReason: reason,
            errorMessage: "Host inference unavailable." } });
        } finally {
          stream.end();
        }
      }
      void run();
      return stream;
    },
  });
}
