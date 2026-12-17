import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/compat";

// Offline model for the quota integration test and native UI checks.
export default function (pi) {
  const native = process.env.ARMETIQ_CHAT_QUOTA_FIXTURE_NATIVE === "1";
  const provider = "quota-fixture";
  const api = `${provider}-offline-fixture`;
  if (!native) globalThis.fetch = async () => new Response(null, { status: 503 });
  const modelIds = ["fixture-quota", "fixture-alternate"];
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  pi.registerProvider(provider, {
    baseUrl: "http://127.0.0.1:1",
    apiKey: "fixture-only",
    api,
    models: modelIds.map((id) => ({
      id, name: id === modelIds[0] ? "Quota Fixture" : "Quota Fixture Alternate",
      reasoning: false, input: ["text"], cost, contextWindow: 32_000, maxTokens: 1_000,
    })),
    streamSimple(model, ctx) {
      const message = ctx.messages.findLast(({ role }) => role === "user");
      const text = typeof message?.content === "string" ? message.content : message?.content?.find(({ type }) => type === "text")?.text;
      const blocked = ["quota", "unknown", "partial"].includes(text);
      const generic = text === "generic";
      const timestamp = Date.now();
      const resetsAt = text === "unknown" ? undefined : timestamp + (native ? 20_000 : 10_000);
      const content = text === "partial" ? [{ type: "text", text: "The fixture already did work." }]
        : blocked || generic ? [] : [{ type: "text", text: text === "Continue where you left off." ? "Fixture continued once." : "Fixture replied normally." }];
      const reply = {
        role: "assistant", provider, model: model.id, api, timestamp, content,
        usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } },
        stopReason: blocked || generic ? "error" : "stop",
        ...(blocked && {
          errorMessage: "Fixture quota exceeded.",
          armetiqQuota: { resetsAt },
        }),
        ...(generic && { errorMessage: "The request failed (HTTP 429)." }),
      };
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        stream.push(reply.stopReason === "error" ? { type: "error", reason: "error", error: reply } : { type: "done", reason: "stop", message: reply });
        stream.end();
      });
      return stream;
    },
  });
}
