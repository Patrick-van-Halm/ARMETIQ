import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";

export const inferenceTitle = "armetiq-eval-inference-v1";
export const inferenceModel = "openai-codex/gpt-6.1-terra";
export const codexRequestCeilingUsd = 2.63;
// aislop-ignore-next-line ai-slop/hardcoded-url -- pin the authenticated endpoint so sandbox input cannot redirect it.
const baseUrl = "https://chatgpt.com/backend-api";
const requestBytes = 256 * 1024;
const responseBytes = 512 * 1024;
const maxTokens = 8192;
const counters = ["input", "output", "cacheRead", "cacheWrite"];
const stopReasons = ["stop", "length", "toolUse"];
const emptyUsage = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const count = value => Number.isSafeInteger(value) && value >= 0;
const money = value => Number.isFinite(value) && value >= 0;
const name = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value);
const callId = value => typeof value === "string" && /^[A-Za-z0-9_|-]{1,256}$/.test(value);
const text = value => typeof value === "string" && value.length <= requestBytes;
const own = (value, ...keys) => object(value) && Object.keys(value).every(key => keys.includes(key));
function requireValid(condition) {
  if (!condition) throw new Error("Invalid inference data.");
}

// Parameters and generated arguments remain inert JSON; reject prototype keys and deep/wide trees.
function json(value, depth = 0) {
  if (depth > 24) return false;
  if (Array.isArray(value)) return value.length <= 1024 && value.every(item => json(item, depth + 1));
  if (object(value)) return Object.entries(value).every(([key, item]) =>
    !["__proto__", "constructor", "prototype"].includes(key) && json(item, depth + 1));
  return value === null || typeof value === "boolean" || text(value) || Number.isFinite(value);
}

function blocks(value, assistant = false, parse = true) {
  requireValid(Array.isArray(value) && value.length <= 128);
  return value.map(block => {
    if (block?.type === "text") {
      requireValid((!parse || own(block, "type", "text")) && text(block.text));
      return { type: "text", text: block.text };
    }
    requireValid(assistant && block?.type === "toolCall"
      && (!parse || own(block, "type", "id", "name", "arguments")) && callId(block.id)
      && name(block.name) && object(block.arguments) && json(block.arguments));
    return { type: "toolCall", id: block.id, name: block.name, arguments: block.arguments };
  });
}

function tools(value) {
  requireValid(Array.isArray(value) && value.length <= 128);
  const names = new Set();
  for (const tool of value) {
    requireValid(own(tool, "name", "description", "parameters") && name(tool.name) && text(tool.description)
      && object(tool.parameters) && json(tool.parameters) && !names.has(tool.name));
    names.add(tool.name);
  }
  return value;
}

function contextFrom(raw, model) {
  requireValid(typeof raw === "string" && raw.length <= requestBytes && Buffer.byteLength(raw) <= requestBytes);
  const value = JSON.parse(raw);
  requireValid(own(value, "messages") && Array.isArray(value.messages)
    && value.messages.length > 0 && value.messages.length <= 256);
  const declared = new Set();
  let interactive = false;
  const messages = value.messages.map(message => {
    const { role, content } = message ?? {};
    const timestamp = 0;
    switch (role) {
      case "system": {
        requireValid(own(message, "role", "content", "toolsAdded", "toolsRemoved", "sections"));
        const { toolsAdded = [], toolsRemoved = [], sections = {} } = message;
        requireValid(Array.isArray(toolsRemoved) && toolsRemoved.length <= 128
          && toolsRemoved.every(item => own(item, "name") && name(item.name))
          && object(sections) && json(sections) && Object.values(sections).every(value => value === null || text(value)));
        for (const tool of tools(toolsAdded)) declared.add(tool.name);
        for (const tool of toolsRemoved) declared.delete(tool.name);
        return { role, content: text(content) ? content : blocks(content), toolsAdded, toolsRemoved, sections, timestamp };
      }
      case "user":
        requireValid(own(message, "role", "content"));
        interactive = true;
        return { role, content: text(content) ? content : blocks(content), timestamp };
      case "assistant":
        requireValid(own(message, "role", "content", "stopReason") && stopReasons.includes(message.stopReason));
        return { role, content: blocks(content, true), stopReason: message.stopReason, timestamp,
          api: model.api, provider: model.provider, model: model.id, usage: { ...emptyUsage(), totalTokens: 0, cost: { ...emptyUsage(), total: 0 } } };
      case "toolResult":
        requireValid(own(message, "role", "content", "toolCallId", "toolName", "isError") && callId(message.toolCallId)
          && name(message.toolName) && typeof message.isError === "boolean");
        return { ...message, content: blocks(content), timestamp };
      default:
        throw new Error("Invalid inference message.");
    }
  });
  requireValid(interactive);
  return { context: { messages }, declared };
}

function receipt(usage, model, useSdkPricing) {
  requireValid(counters.every(key => count(usage?.[key])) && count(usage.totalTokens) && usage.output <= maxTokens);
  const tokens = Object.fromEntries(counters.map(key => [key, usage[key]]));
  const totalTokens = Object.values(tokens).reduce((sum, value) => sum + value, 0);
  requireValid(totalTokens > 0 && totalTokens === usage.totalTokens && totalTokens - tokens.output <= model.contextWindow);
  if (useSdkPricing) {
    requireValid(counters.every(key => money(usage.cost?.[key])) && money(usage.cost.total));
    const cost = Object.fromEntries([...counters, "total"].map(key => [key, usage.cost[key]]));
    requireValid(cost.total > 0);
    const sum = counters.reduce((total, key) => total + cost[key], 0);
    requireValid(Math.abs(sum - cost.total) <= Number.EPSILON * Math.max(sum, cost.total));
    return { ...tokens, totalTokens, cost };
  }
  // The fake adapter uses host catalog rates; sandbox transcripts never supply usage or costs.
  const rates = model.cost.tiers?.filter(tier => (tier.inputTokensAbove ?? Infinity) < totalTokens - tokens.output).at(-1) ?? model.cost;
  const cost = Object.fromEntries(counters.map(key => [key, tokens[key] * rates[key] / 1e6]));
  return { ...tokens, totalTokens, cost: { ...cost, total: Object.values(cost).reduce((sum, value) => sum + value, 0) } };
}

function responseFrom(result, usage, declared) {
  // Do not forward signatures, continuation handles, provider diagnostics, or provider errors.
  requireValid(result.content.every(block => block.type !== "toolCall" || (!block.argumentsError && !block.namespace)));
  const content = blocks(result.content.filter(block => block.type !== "thinking"), true, false);
  requireValid(content.every(block => block.type !== "toolCall" || declared.has(block.name)));
  const value = JSON.stringify({ ok: true, content, usage, stopReason: result.stopReason });
  requireValid(Buffer.byteLength(value) <= responseBytes);
  return { value };
}

function validatePayload(body) {
  requireValid(body.model === "gpt-6.1-terra" && body.store === false && body.stream === true
    && count(body.max_output_tokens) && body.max_output_tokens >= 16 && body.max_output_tokens <= maxTokens
    && !Object.hasOwn(body, "previous_response_id") && (!body.tools || body.tools.every(tool => tool.type === "function")));
}

function boundedFetch(signal, onSend, trace) {
  let sent = false;
  return async (url, init) => {
    requireValid(!sent && String(url) === `${baseUrl}/codex/responses` && init?.method === "POST");
    signal.throwIfAborted();
    sent = true;
    await onSend();
    signal.throwIfAborted();
    const response = await fetch(url, { ...init, signal, redirect: "error" });
    trace.status = response.status;
    trace.reason = response.ok ? "stream" : "http";
    if (!response.body) return response;
    let bytes = 0;
    return new Response(response.body.pipeThrough(new TransformStream({ transform(chunk, controller) {
      bytes += chunk.byteLength;
      requireValid(bytes <= 4 * 1024 * 1024);
      controller.enqueue(chunk);
    } })), { status: response.status, headers: response.headers });
  };
}

function providerOptions(apiKey, signal, onSend, trace) {
  let outputLimit;
  return { apiKey, signal, maxTokens, reasoning: "low", transport: "sse", maxRetries: 0, disableContinuation: true,
    onPayload(body) {
      validatePayload(body);
      outputLimit = body.max_output_tokens;
    },
    fetch: boundedFetch(signal, () => {
      requireValid(outputLimit);
      return onSend(outputLimit);
    }, trace),
  };
}

function untilAborted(result, signal) {
  signal.throwIfAborted();
  let abort;
  const cancelled = new Promise((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
  });
  return Promise.race([result, cancelled]).finally(() => signal.removeEventListener("abort", abort));
}

export function createTrialBudget(model, limit) {
  if (model !== inferenceModel || typeof limit !== "number" || !Number.isSafeInteger(limit * 1e6) || limit < codexRequestCeilingUsd || limit > 10) {
    throw new Error(`Sandboxed trials require ${inferenceModel} and a reviewed batchLimitUsd between ${codexRequestCeilingUsd} and 10.`);
  }
  // Even a serial attempt can dispatch concurrent parent, title and worker requests.
  return createInferenceBudget({ maxCostUsd: limit, queue: true });
}

export function createInferenceBudget({ maxCostUsd, queue = false }) {
  requireValid(money(maxCostUsd) && maxCostUsd > 0);
  let heldCents = 0;
  let uncertainCents = 0;
  let costUsd = 0;
  let unsafe = false;
  let released = Promise.withResolvers();
  return {
    waitForRelease() {
      if (queue && heldCents && !unsafe) return released.promise;
    },
    reserve(amount) {
      const cents = Math.round(amount * 100);
      requireValid(count(cents) && cents / 100 === amount);
      if (unsafe || costUsd + (heldCents + uncertainCents + cents) / 100 > maxCostUsd) return;
      heldCents += cents;
      return actual => {
        heldCents -= cents;
        released.resolve();
        released = Promise.withResolvers();
        if (actual === undefined) uncertainCents += cents;
        else {
          costUsd += actual;
          unsafe ||= actual > amount;
        }
      };
    },
    stats: () => ({ costUsd, reservedUsd: heldCents / 100, uncertainUsd: uncertainCents / 100 }),
  };
}

function requestReservation(model, useSdkPricing, outputLimit) {
  const rates = [model.cost, ...(model.cost?.tiers ?? [])];
  requireValid(rates.every(rate => counters.every(key => money(rate?.[key]))));
  // Reserve the entire advertised input window plus the output ceiling. Pi's pinned Codex
  // adapter can apply a priority tier with up to 2x pricing for Terra.
  const tierCeiling = useSdkPricing ? 2 : 1;
  const reservation = Math.ceil(100 * tierCeiling * (model.contextWindow * Math.max(...rates.flatMap(rate => [rate.input, rate.cacheRead, rate.cacheWrite]))
    + outputLimit * Math.max(...rates.map(rate => rate.output))) / 1e6) / 100;
  requireValid(money(reservation) && (!useSdkPricing || reservation <= codexRequestCeilingUsd));
  return reservation;
}

export function createInferenceBridge({ streamSimple, model, apiKey, signal, budget, maxCostUsd, maxRequests = 64, timeoutMs = 45_000, useSdkPricing = false, journal, slot }) {
  const stop = new AbortController();
  const stopSignal = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  requireValid(typeof streamSimple === "function" && typeof apiKey === "string" && apiKey.trim().length > 0
    && (maxCostUsd === undefined || (money(maxCostUsd) && maxCostUsd > 0))
    && Number.isSafeInteger(maxRequests) && maxRequests > 0 && maxRequests <= 1000
    && Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 120_000
    && Number.isSafeInteger(model?.contextWindow) && model.contextWindow > 0);
  const ceiling = requestReservation(model, useSdkPricing, maxTokens);
  requireValid(!useSdkPricing || ceiling === codexRequestCeilingUsd);
  // With a shared ledger, maxCostUsd is only a local settled-spend stop, not an in-flight ceiling.
  const jobStop = budget && maxCostUsd !== undefined ? maxCostUsd : Infinity;
  const ledger = budget ?? createInferenceBudget({ maxCostUsd });
  const totals = emptyUsage();
  let requests = 0;
  let completed = 0;
  let rejected = 0;
  let costUsd = 0;
  let heldCents = 0;
  const reservedUsd = () => heldCents / 100;
  let uncertainUsd = 0;
  const fail = code => ({ value: JSON.stringify({ ok: false, code }) });

  // Cache routing is a host decision, never a field from the sandbox event.
  function reply(event, sessionId) {
    if (event?.type !== "extension_ui_request" || event.method !== "input" || event.title !== inferenceTitle) return;
    if (stopSignal.aborted || requests + rejected >= maxRequests || costUsd + uncertainUsd >= jobStop) {
      rejected++;
      return fail("unavailable");
    }
    let request;
    try {
      request = contextFrom(event.placeholder, model);
    } catch {
      rejected++;
      return fail("invalid_request");
    }
    requests++;
    return infer(request, sessionId);
  }

  async function infer({ context, declared }, sessionId) {
    let actual, settle, finish, reservation, outputLimit;
    const trace = { reason: "transport" };
    const controller = new AbortController();
    const scope = AbortSignal.any([stopSignal, controller.signal]);
    let timer;
    async function admit(limit) {
      outputLimit = limit;
      reservation = requestReservation(model, useSdkPricing, limit);
      while (!scope.aborted && costUsd + uncertainUsd < jobStop) {
        settle = ledger.reserve(reservation);
        if (settle) {
          heldCents += Math.round(reservation * 100);
          finish = journal?.(slot, reservation, limit);
          timer = setTimeout(() => controller.abort(new DOMException("Request deadline", "TimeoutError")), timeoutMs);
          return;
        }
        const released = ledger.waitForRelease();
        if (!released) break;
        await untilAborted(released, scope);
      }
      rejected++;
      throw new Error("Request not admitted.");
    }
    try {
      if (!useSdkPricing) await admit(maxTokens);
      const options = providerOptions(apiKey, scope, useSdkPricing ? admit : () => {}, trace);
      if (sessionId) options.sessionId = sessionId;
      const stream = streamSimple(model, context, options);
      const result = await untilAborted(stream.result(), scope);
      requireValid(settle && result?.role === "assistant" && (!useSdkPricing || trace.status === 200));
      trace.reason = stopReasons.includes(result.stopReason) ? "invalid_usage" : "provider_error";
      const usage = receipt(result.usage, model, useSdkPricing);
      requireValid(usage.output <= outputLimit);
      finish?.(usage, trace.status);
      actual = usage.cost.total;
      for (const key of counters) totals[key] += usage[key];
      costUsd += actual;
      requireValid(actual <= reservation && stopReasons.includes(result.stopReason));
      const response = responseFrom(result, usage, declared);
      completed++;
      return response;
    } catch {
      if (!settle && !scope.aborted && outputLimit) return fail("unavailable");
      return fail(scope.aborted ? "cancelled" : "inference_failed");
    } finally {
      clearTimeout(timer);
      controller.abort();
      if (settle) {
        heldCents -= Math.round(reservation * 100);
        settle(actual);
        if (actual === undefined) {
          uncertainUsd += reservation;
          finish?.(undefined, trace.status, scope.reason?.name === "TimeoutError" ? "timeout" : trace.reason);
        }
      }
    }
  }
  return {
    reply,
    close: () => stop.abort(),
    stats: () => ({ requests, completed, rejected, ...totals, costUsd, reservedUsd: reservedUsd(), uncertainUsd }),
  };
}

// sdkRoot must be a caller-approved npm prefix outside the sandbox, not discoverable from its RPC input.
export async function createCodexInferenceBridge({ sdkRoot, modelId = "gpt-6.1-terra", ...options }) {
  requireValid(typeof sdkRoot === "string" && isAbsolute(sdkRoot) && modelId === "gpt-6.1-terra");
  const installed = join(await realpath(sdkRoot), "node_modules", "@earendil-works", "pi-ai");
  const adapter = join(installed, "dist", "api", "openai-codex-responses.js");
  const catalog = join(installed, "dist", "providers", "openai-codex.models.js");
  requireValid(await realpath(adapter) === adapter && await realpath(catalog) === catalog);
  const manifest = JSON.parse(await readFile(join(installed, "package.json"), "utf8"));
  requireValid(manifest.name === "@earendil-works/pi-ai" && manifest.version === "1.10.0");
  const [{ streamSimple }, { OPENAI_CODEX_MODELS }] = await Promise.all([adapter, catalog].map(path => import(pathToFileURL(path).href)));
  const model = OPENAI_CODEX_MODELS[modelId];
  requireValid(model?.baseUrl === baseUrl && model.api === "openai-codex-responses" && `${model.provider}/${model.id}` === inferenceModel);
  return createInferenceBridge({ ...options, streamSimple, useSdkPricing: true, model: { ...model, compat: { ...model.compat,
    supportsOpenAIGrammarTools: false, supportsAdditionalTools: false, supportsToolSearch: false } } });
}
