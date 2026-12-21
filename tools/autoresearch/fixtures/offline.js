import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";

// Only for the transport smoke test. Never loaded by a scored trial.
export default function offline(pi) {
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  pi.registerProvider("eval-local", {
    baseUrl: "http://127.0.0.1:0", apiKey: "offline", api: "eval-local",
    models: [{ id: "fixture", name: "Transport control", input: ["text"], reasoning: false,
      contextWindow: 128000, maxTokens: 512, cost }],
    streamSimple(model, context) {
      const stream = createAssistantMessageEventStream();
      const result = context.messages.find(message => message.role === "toolResult");
      const title = context.systemPrompt?.includes("You title chat sessions.");
      const read = !title && !result;
      const path = JSON.stringify(context.messages).includes("Read courier-labels/src/labels.ts") ? "courier-labels/src/labels.ts" : "receipt.txt";
      const scripted = JSON.parse(process.env.ARMETIQ_TEST_CALL ?? "null");
      const child = scripted?.name === "subagent" && process.env.ARMETIQ_SUBAGENT_ROLE === "worker";
      const call = scripted && !child ? scripted : { name: "read", arguments: { path } };
      const content = read
        ? [{ type: "toolCall", id: "lookup", ...call }]
        : [{ type: "text", text: title ? "Fixture title" : JSON.stringify(result.content) }];
      const message = { role: "assistant", provider: model.provider, model: model.id, api: model.api,
        content, timestamp: Date.now(), stopReason: read ? "toolUse" : "stop",
        usage: { input: 5, output: 2, cacheRead: 3, cacheWrite: 0, totalTokens: 10, cost: { ...cost, total: 0 } } };
      stream.push({ type: "done", reason: message.stopReason, message });
      stream.end();
      return stream;
    },
  });
}
