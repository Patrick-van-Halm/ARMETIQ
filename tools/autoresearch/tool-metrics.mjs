import { actionFor, actionsByTool } from "./subtools.mjs";
import { graphSectionsByName } from "./graph-variants.mjs";

const splitGraph = native => ({
  ...graphSectionsByName("grouped", native),
  ...graphSectionsByName("individual", native),
});

const catalogPrefix = "armetiq-eval-tools:";
const counters = ["calls", "errors", "nested", "resultBytes", "durationMs"];
const zero = () => ({ calls: 0, errors: 0, nested: 0, resultBytes: 0, durationMs: 0 });

// A final event also exists for invalid arguments and blocked calls, even without a start.
// Count RPC executions, never the second copy in a toolResult message or a worker snapshot.
export function observeTools(target, context = {}) {
  const sectionsByName = splitGraph(Boolean(context.nativeGraph));
  const registered = new Set();
  const calls = new Map();
  const active = new Map();
  return {
    record(event) {
      if (event.type === "extension_ui_request" && event.method === "notify" && event.message?.startsWith(catalogPrefix)) {
        for (const name of JSON.parse(event.message.slice(catalogPrefix.length))) registered.add(name);
      }
      const split = Object.hasOwn(sectionsByName, event.toolName) && sectionsByName[event.toolName];
      const family = split ? "code_graph" : event.toolName;
      if (event.type === "tool_execution_start") {
        const input = event.args ?? event.input;
        const selected = actionFor(family, input, context);
        const action = !split ? selected : split.length === 1 ? split[0] :
          split.includes(selected) ? selected : "unknown";
        active.set(event.toolCallId, { time: performance.now(), tool: event.toolName, action });
      }
      if (event.type !== "tool_execution_end") return;
      const started = active.get(event.toolCallId);
      active.delete(event.toolCallId);
      if (started && started.tool !== event.toolName) throw new Error("Mismatched tool execution telemetry.");
      const name = registered.has(event.toolName) || (target && family === target) ? family : "other";
      const item = zero();
      item.calls = 1;
      if (event.isError || event.result?.isError) {
        const text = event.result?.content?.[0]?.text;
        // A completed failing suite, a blocked handoff and an archived chat are useful outcomes.
        const expected = (name === "check" && Number.isInteger(event.result?.details?.exit_code))
          || (name === "ask_orchestrator" && text?.startsWith("No answer was given."))
          || (name === "read_session" && text?.includes("Session is archived. Restore it before reading."));
        if (!expected) item.errors++;
      }
      if (event.parentToolCallId) item.nested++;
      item.resultBytes += Buffer.byteLength(JSON.stringify(event.result?.content ?? []));
      const duration = event.durationMs ?? (started === undefined ? 0 : performance.now() - started.time);
      item.durationMs += Math.max(0, Math.round(duration));
      const total = calls.get(name) ?? zero();
      accumulate(total, item);
      if (Object.hasOwn(actionsByTool, name)) {
        const action = started?.action ?? "unknown";
        total.actions ??= Object.create(null);
        accumulate(total.actions[action] ??= zero(), item);
      }
      calls.set(name, total);
    },
    finish() {
      if (active.size) throw new Error("Incomplete tool execution telemetry.");
      if (target && !registered.size) throw new Error("Missing tool registration telemetry.");
      const supports = sections => !context.expectedActions || context.expectedActions.some(action => sections.includes(action));
      const targetRegistered = target !== "code_graph" ? registered.has(target) :
        (registered.has(target) && supports(graphSectionsByName("unified", Boolean(context.nativeGraph)).code_graph)) ||
        Object.entries(sectionsByName).some(([name, sections]) => registered.has(name) && supports(sections));
      return { toolUsage: Object.fromEntries(calls), ...(target && { targetRegistered }) };
    },
  };
}

function accumulate(total, item) {
  for (const key of counters) total[key] += item[key];
}

function validate(item) {
  if (!item || !counters.every(key => Number.isSafeInteger(item[key]) && item[key] >= 0)
    || !item.calls || item.errors > item.calls || item.nested > item.calls) throw new Error("Invalid tool measurements.");
}

export function addToolUsage(totals, usage) {
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) throw new Error("Missing tool measurements.");
  for (const [name, item] of Object.entries(usage)) {
    validate(item);
    const total = totals.get(name) ?? zero();
    if (Object.hasOwn(actionsByTool, name)) {
      const sum = zero();
      total.actions ??= Object.create(null);
      for (const [action, stats] of Object.entries(item.actions ?? {})) {
        if (action !== "unknown" && !actionsByTool[name].includes(action)) throw new Error("Invalid tool action.");
        validate(stats);
        accumulate(sum, stats);
        accumulate(total.actions[action] ??= zero(), stats);
      }
      if (counters.some(key => item[key] !== sum[key])) throw new Error("Inconsistent action measurements.");
    } else if (item.actions) throw new Error("Unexpected action measurements.");
    accumulate(total, item);
    totals.set(name, total);
  }
}

export function adopted({ target, expectedActions }, row) {
  const usage = row.toolUsage[target];
  if (!row.targetRegistered || !usage) return false;
  if (!expectedActions) return usage.calls > usage.errors;
  return expectedActions.some(action => {
    const stats = usage.actions?.[action];
    return stats && stats.calls > stats.errors;
  });
}

export function toolGrade(job, row) {
  const { target, phase, maxTargetCalls } = job;
  if (!target) return row.correct;
  if (typeof row.targetRegistered !== "boolean") throw new Error(`Missing registration evidence for ${target}.`);
  const usage = row.toolUsage[target] ?? zero();
  if (!row.correct || !row.targetRegistered) return false;
  if (phase === "discrimination") return usage.calls === 0;
  if (phase === "efficiency" && (usage.errors || usage.calls > (maxTargetCalls ?? 1))) return false;
  return adopted(job, row);
}
