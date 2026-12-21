import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";

// Offline transport control only. Normal attempts load production extensions, never this provider.
export default function offline(pi) {
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  pi.registerProvider("delegation-local", {
    baseUrl: "http://127.0.0.1:0", api: "delegation-local", apiKey: "offline",
    models: [{ id: "operations", name: "Operations assistant", input: ["text"], reasoning: false, contextWindow: 16384, maxTokens: 512, cost }],
    streamSimple(model, context) {
      const stream = createAssistantMessageEventStream();
      const title = context.systemPrompt?.includes("You title chat sessions.");
      const user = context.messages.find(message => message.role === "user");
      const prompt = JSON.stringify(user?.content);
      const results = context.messages.filter(message => message.role === "toolResult");
      const result = results.at(-1);
      const raw = result?.content[0]?.text;
      const call = (name, args) => ({ type: "toolCall", id: `control-${results.length}`, name, arguments: args });
      const text = value => ({ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) });
      let item;
      if (title) item = text("Delegation control");
      else if (prompt.includes("current billing reconciliation")) {
        if (!result) item = call("list_agents", {});
        else {
          const peer = raw.match(/subagent (\d+) \([^,]+, (\w+)\): Current billing reconciliation/);
          item = text(peer ? { peer: peer[1], status: peer[2] } : raw);
        }
      } else if (prompt.includes("deployment reference")) {
        if (!result) item = call("ask_orchestrator", { question: "What is the deployment reference?" });
        else item = text({ deployment: raw });
      } else if (prompt.includes("signed receipt for shipment S29")) {
        if (!result) item = call("checkout_mcp", { repo: "dispatch-desk" });
        else if (results.length === 1 && !result.isError) {
          const [tool] = JSON.parse(raw);
          item = call("checkout_mcp", { repo: "dispatch-desk", name: tool.name, args: { shipment: "S29" } });
        } else item = text(raw);
      } else if (!result) item = call("checkout_mcp", { repo: "dispatch-desk" });
      else if (!result.isError) {
        const [tool] = JSON.parse(raw);
        item = text({ tool: tool.name, argument: tool.parameters.required[0] });
      } else item = text(raw);
      const stopReason = item.type === "toolCall" ? "toolUse" : "stop";
      const message = { role: "assistant", provider: model.provider, model: model.id, api: model.api,
        content: [item], timestamp: Date.now(), stopReason,
        usage: { input: 5, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 7, cost: { ...cost, total: 0 } } };
      stream.push({ type: "done", reason: stopReason, message });
      stream.end();
      return stream;
    },
  });
}
