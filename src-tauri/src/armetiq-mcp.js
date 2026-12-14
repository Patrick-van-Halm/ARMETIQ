import { readFileSync } from "node:fs";
import { availableUltrafast } from "./model-speed.js";
import { AcpToolServer } from "./acp-tool-server.js";

const tools = JSON.parse(readFileSync(new URL("./armetiq-tools.json", import.meta.url), "utf8"));

async function call(ctx, name, args, signal) {
  const request = { name, arguments: args };
  if (name === "models_list" || name === "agents_create") {
    const listing = name === "models_list";
    const targets = listing ? [] : [args.orchestrator, ...(args.cases ?? [])];
    const available = ctx.modelRegistry.getAvailable().filter((model) => listing
      ? args.provider === undefined || model.provider === args.provider
      : targets.some((target) => target.provider === model.provider && target.id === model.id));
    const offset = listing ? args.offset ?? 0 : 0;
    const page = listing ? available.slice(offset, offset + 10) : available;
    // Never forward registry objects: they can contain provider headers.
    const models = page.map(({ provider, id, name, api, baseUrl, contextWindow, maxTokens, reasoning, input, thinkingLevelMap, cost }) =>
      ({ provider, id, name, api, baseUrl, contextWindow, maxTokens, reasoning, input, thinkingLevelMap,
        cost: cost && { input: cost.input, output: cost.output } }));
    const ultrafast = listing || targets.some((target) => target.speed === "ultrafast")
      ? await availableUltrafast(ctx.modelRegistry, page) : [];
    request.catalog = { models, ultrafast, nextOffset: offset + page.length < available.length ? offset + page.length : null };
  }
  const raw = await ctx.ui.input(`armetiq-mcp:${JSON.stringify(request)}`, undefined, { signal });
  if (!raw) throw new Error("ARMETIQ request cancelled.");
  const { result, error } = JSON.parse(raw);
  if (error) throw new Error(error);
  if (name === "session_create" || name === "session_rename") ctx.ui.notify("armetiq-session-title-changed");
  return { content: [{ type: "text", text: JSON.stringify(result) }] };
}

export default function (pi) {
  // Stack coordinators and one-off chats disable all external MCP loading.
  // Expose only the built-in handlers there, without enabling user servers.
  if (process.argv.includes("--no-mcp") || typeof pi.registerMcpServer !== "function") {
    for (const { name, description, inputSchema } of tools) {
      const qualified = `mcp__armetiq__${name}`;
      pi.registerTool({
        name: qualified, label: `ARMETIQ: ${name}`, description, parameters: inputSchema,
        execute: (_id, args, signal, _update, ctx) => call(ctx, name, args, signal),
      });
    }
    return;
  }

  const server = new AcpToolServer();
  pi.on("session_start", async (_event, ctx) => {
    await server.start();
    const route = server.add({
      tools: tools.map(({ name, description, inputSchema }) => ({ name, description, parameters: inputSchema })),
      call({ params }, reply) {
        call(ctx, params.name, params.arguments ?? {}, ctx.signal).then(reply, (error) =>
          reply({ isError: true, content: [{ type: "text", text: error.message }] }));
      },
    });
    pi.registerMcpServer("armetiq", {
      url: route.url,
      exposure: "direct",
      headers: { Authorization: route.headers[0].value },
      description: "Manage ARMETIQ sessions, desktop preferences and agent profiles.",
    });
  });
  pi.on("session_shutdown", () => server.close());
}
