import { rmSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import registerMemory from "./memory.js";
import { registerSkillReader } from "./skill-reading.js";
import { checkoutMcpName, checkoutRuntime, checkoutScopeBlock, checkoutToolAllowed, installCheckoutGuard } from "./stack-checkout.js";
import { registerTranscriptRedaction } from "./transcript-redaction.js";

const dispatch = "armetiq_checkout_dispatch";
const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const text = (message) => [{ type: "text", text: message }];

export default function (pi) {
  // Login shells may supply Git overrides that would redirect tools to a different checkout.
  for (const key of Object.keys(process.env)) if (/^GIT_/i.test(key)) delete process.env[key];
  process.env.ARMETIQ_STACK_DIRECT = "1";
  process.env.ARMETIQ_STACK_CHECKOUT = "1";
  registerTranscriptRedaction(pi);
  registerMemory(pi, { projectOnly: true });
  let scope;
  let request;

  // Pi has no execute-tool RPC. This offline provider emits only a fixed dispatch
  // call and a stop; validation, hooks and MCP execution remain Pi's responsibility.
  pi.registerProvider(checkoutRuntime, {
    baseUrl: "http://127.0.0.1:0",
    api: checkoutRuntime,
    apiKey: "offline",
    models: [{ id: checkoutRuntime, name: "Offline checkout dispatcher", reasoning: false, input: ["text"], cost, contextWindow: 1_000_000, maxTokens: 1024 }],
    streamSimple(model) {
      const stream = createAssistantMessageEventStream();
      const issue = request && !request.issued;
      if (issue) request.issued = true;
      const message = {
        role: "assistant", provider: model.provider, model: model.id, api: model.api,
        content: issue ? [{ type: "toolCall", id: `checkout_${request.id}`, name: dispatch, arguments: {} }] : text("Done"),
        usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } },
        stopReason: issue ? "toolUse" : "stop", timestamp: Date.now(),
      };
      stream.push({ type: "done", reason: message.stopReason, message });
      stream.end();
      return stream;
    },
  });

  pi.registerCommand("armetiq-checkout-init", {
    description: "Initialize the private checkout dispatcher",
    async handler(args) {
      if (scope) throw new Error("This checkout already has a scope.");
      scope = JSON.parse(args);
      installCheckoutGuard(process.cwd(), scope.nested);
    },
  });
  pi.registerCommand("armetiq-checkout-call", {
    description: "Stage a private checkout tool call",
    async handler(args, ctx) {
      if (!scope || request || ctx.model?.provider !== checkoutRuntime || ctx.model.id !== checkoutRuntime) throw new Error("Checkout dispatcher is not ready.");
      request = JSON.parse(args);
    },
  });
  pi.on("input", (event, ctx) => request && event.text === "Dispatch checkout tool." && ctx.model?.provider === checkoutRuntime ? undefined : { action: "handled" });
  pi.on("agent_end", () => { request = undefined; });
  pi.on("session_shutdown", () => {
    const dir = process.env.PI_CODING_AGENT_DIR;
    if (process.env.ARMETIQ_STACK_DIRECT_REMOTE && /^\/tmp\/armetiq-checkout-[0-9a-f-]{36}$/.test(dir ?? "")) {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  pi.on("tool_call", (event, ctx) => {
    if (event.toolName === dispatch) return undefined;
    const authorizedMcp = request?.toolName === "checkout_mcp" && checkoutMcpName(event.toolName) &&
      event.toolName === request.args?.name && event.parentToolCallId === `checkout_${request.id}/1`;
    if (!scope || (!checkoutToolAllowed(event.toolName) && !authorizedMcp)) return { block: true, reason: "Tool is not available in a stack checkout." };
    return checkoutScopeBlock(event, ctx.cwd, scope.nested);
  });

  registerSkillReader(pi, (id) => {
    const index = typeof id === "number" ? id - 1 : scope?.skills.findIndex((skill) => skill.name === id);
    const skill = scope?.skills[index];
    if (!skill || !process.env.ARMETIQ_STACK_DIRECT_REMOTE) return skill;
    const path = process.env[`ARMETIQ_STACK_SKILL_${index}`];
    return path && { ...skill, path };
  });

  pi.registerTool({
    name: "checkout_mcp",
    label: "Repository MCP",
    description: "List approved MCP tools in this checkout, or call one by exact name and args.",
    parameters: Type.Object({ name: Type.Optional(Type.String({ minLength: 1 })), args: Type.Optional(Type.Object({}, { additionalProperties: true })) }),
    async execute(_id, { name, args }, signal, onUpdate, ctx) {
      const catalog = () => ctx.tools.filter((tool) => checkoutMcpName(tool.name));
      const hasServers = pi.getMcpServers().some(({ config }) => config.enabled !== false);
      if (name !== undefined && !checkoutMcpName(name)) return { content: text("Choose an exact MCP tool name from this checkout's list."), isError: true, details: {} };
      let available = catalog();
      // Pi registers MCP tools asynchronously after connecting to their servers.
      const deadline = Date.now() + 2_000;
      while (hasServers && Date.now() < deadline && !(name === undefined ? available.length : available.some((tool) => tool.name === name))) {
        await delay(50, undefined, { signal });
        available = catalog();
      }
      if (name === undefined) {
        const tools = available.map(({ name, description, parameters }) => ({ name, description, parameters }));
        const empty = hasServers ? "No approved MCP tools are connected yet. Check server status or retry." : "No approved MCP tools are configured for this checkout.";
        return { content: text(tools.length ? JSON.stringify(tools) : empty), details: {}, structuredContent: tools };
      }
      if (!available.some((tool) => tool.name === name)) return { content: text("That MCP tool is not available in this checkout."), isError: true, details: {} };
      const outcome = await ctx.executeTool(name, args ?? {}, { signal, onUpdate });
      return { ...outcome.result, isError: outcome.isError };
    },
  });

  pi.registerTool({
    name: dispatch,
    label: "Checkout dispatch",
    description: "Private transport for a single checkout tool",
    parameters: Type.Object({}),
    async execute(_id, _input, signal, _onUpdate, ctx) {
      const { toolName, args } = request;
      // The nested execution events carry the full result and incremental updates over RPC.
      await ctx.executeTool(toolName, args, { signal });
      return { content: text("Done"), details: {} };
    },
  });
}
