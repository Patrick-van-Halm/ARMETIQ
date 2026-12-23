import { modelUsage } from "../../src-tauri/src/name-session.js";
import { observeTools } from "./tool-metrics.mjs";

const fields = ["input", "output", "cacheRead", "cacheWrite"];
const hasCost = cost => Number.isFinite(cost) && cost >= 0;
const hasUsage = usage => fields.every(key => Number.isSafeInteger(usage?.[key]) && usage[key] >= 0) && hasCost(usage.costUsd);
const countTokens = usage => fields.reduce((sum, key) => sum + usage[key], 0);

export function usageTotals({ usage, titleUsage, stackUsage = [], workerUsage = [] }) {
  if (!Array.isArray(stackUsage) || !Array.isArray(workerUsage)) return;
  const title = titleUsage === undefined ? [] : [titleUsage];
  const observations = [usage, ...title, ...stackUsage, ...workerUsage];
  if (!observations.every(hasUsage)) return;
  const agentTokens = observations.reduce((sum, item) => sum + countTokens(item), 0);
  const costUsd = observations.reduce((sum, item) => sum + item.costUsd, 0);
  if (!Number.isSafeInteger(agentTokens) || agentTokens <= 0 || !hasCost(costUsd)) return;
  return { agentTokens, costUsd, cacheRead: observations.reduce((sum, item) => sum + item.cacheRead, 0) };
}

export function matchesUsageTotals(row, totals) {
  // Allow floating-point roundoff, not a fixed dollar gap that could hide small charges.
  return row.agentTokens === totals.agentTokens && hasCost(row.costUsd)
    && Math.abs(row.costUsd - totals.costUsd) <= Number.EPSILON * Math.max(row.costUsd, totals.costUsd);
}

function add(target, usage) {
  if (usage?.complete !== true || !hasUsage(usage)) {
    throw new Error("Missing or incomplete model usage or cost.");
  }
  for (const key of [...fields, "costUsd"]) target[key] = (target[key] ?? 0) + usage[key];
}

// Keep counters only. Never persist messages, commands, tool arguments or worker transcripts.
export function observe({ target, titleExpected = true, ...context } = {}) {
  const tools = observeTools(target, context);
  const children = new Map();
  const child = id => {
    if (!id) throw new Error("Unidentified subagent usage.");
    if (!children.has(id)) children.set(id, { usage: {} });
    return children.get(id);
  };
  const usage = {};
  const workers = new Map();
  const assignments = new Set();
  let pending = false;
  let titleStarted = false;
  let titleUsage;
  let ready = !titleExpected;
  let settled = false;
  function record(event) {
    tools.record(event);
    if (event.type === "tool_execution_end" && event.toolName === "subagent" && !event.isError) {
      child(event.result?.details?.subagent?.id).launched = true;
    }
    const message = event.type === "entry_appended" ? event.entry : event.type === "message_end" ? event.message : null;
    const details = message?.customType === "armetiq-subagent" ? message.details : null;
    if (details?.report && details.subagent && !details.subagent.repo) {
      // Follow-ups publish cumulative receipts. Sum only per-turn deltas and reconcile the latest receipt.
      child(details.subagent.id).tokens = details.report.status === "finished" ? details.subagent.tokens : null;
    }
    if (["compaction_start", "auto_retry_start"].includes(event.type)) throw new Error("Unmeasured retry or compaction.");
    if (event.type === "agent_settled") settled = !event.aborted;
    if (event.type === "tool_execution_start" && event.toolName === "repo_work") assignments.add(event.toolCallId);
    // A rejected dispatch or replay has no new lead. Any started worker still has to finish below.
    if (event.type === "tool_execution_end" && event.toolName === "repo_work"
      && (event.isError || event.result?.details?.action === "replayed")) assignments.delete(event.toolCallId);
    if (event.type === "message_end" && event.message.role === "assistant") {
      const message = event.message;
      if (pending && message.usage?.armetiqContinuation !== "continued") throw new Error("Incomplete model continuation.");
      pending = message.usage?.armetiqIntermediate === true;
      if (!pending) add(usage, modelUsage(message));
    }
    if (event.type !== "extension_ui_request" || event.method !== "notify") return;
    const notice = event.message ?? "";
    if (notice.startsWith("armetiq-bench-worker-usage:")) {
      const item = JSON.parse(notice.slice(notice.indexOf(":") + 1));
      add(child(item.workerId).usage, { ...item, complete: typeof item.stopReason === "string" && !["error", "aborted"].includes(item.stopReason) });
    }
    if (notice.startsWith("armetiq-bench-title-usage:")) {
      const item = JSON.parse(notice.slice(notice.indexOf(":") + 1));
      if (item.phase === "ready") ready = true;
      if (item.phase === "started") titleStarted = true;
      if (item.phase === "ended") {
        titleUsage = {};
        add(titleUsage, item);
      }
    }
    if (!notice.startsWith("armetiq-stack-usage:")) return;
    const item = JSON.parse(notice.slice(notice.indexOf(":") + 1));
    const key = JSON.stringify([item.callId, item.workerId]);
    const worker = workers.get(key);
    if (item.phase === "started" && !worker) {
      workers.set(key, { usage: {}, ended: false });
      if (item.workerId === "lead") assignments.delete(item.callId);
    } else if (worker && !worker.ended && item.phase === "assistant") add(worker.usage, item);
    else if (worker && item.phase === "ended" && item.complete === true && hasUsage(worker.usage)) worker.ended = true;
    else throw new Error("Incomplete stack telemetry.");
  }
  return {
    record,
    titlePending: () => titleStarted && !titleUsage,
    finish() {
      const stack = [...workers.values()];
      if (!ready || !settled || pending || (titleStarted && !titleUsage)
        || assignments.size || stack.some(worker => !worker.ended)) throw new Error("Incomplete benchmark telemetry.");
      const workerUsage = [...children.values()].map(item => {
        if (!item.launched || !hasUsage(item.usage) || countTokens(item.usage) !== item.tokens) {
          throw new Error("Incomplete subagent token receipt.");
        }
        return item.usage;
      });
      const row = { usage, titleUsage, workerUsage, stackUsage: stack.map(worker => worker.usage), parentUsageComplete: true, ...tools.finish() };
      const totals = usageTotals(row);
      if (!totals) throw new Error("Incomplete benchmark usage or cost totals.");
      return { ...row, agentTokens: totals.agentTokens, costUsd: totals.costUsd };
    },
  };
}
