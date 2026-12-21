const catalogPrefix = "armetiq-eval-tools:";
const counters = ["calls", "errors", "nested", "resultBytes", "durationMs"];
const zero = () => ({ calls: 0, errors: 0, nested: 0, resultBytes: 0, durationMs: 0 });

// A final event also exists for invalid arguments and blocked calls, even without a start.
// Count RPC executions, never the second copy in a toolResult message or a worker snapshot.
export function observeTools(target) {
  const registered = new Set();
  const calls = new Map();
  const active = new Map();
  return {
    record(event) {
      if (event.type === "extension_ui_request" && event.method === "notify" && event.message?.startsWith(catalogPrefix)) {
        for (const name of JSON.parse(event.message.slice(catalogPrefix.length))) registered.add(name);
      }
      if (event.type === "tool_execution_start") active.set(event.toolCallId, performance.now());
      if (event.type !== "tool_execution_end") return;
      const started = active.get(event.toolCallId);
      active.delete(event.toolCallId);
      const name = registered.has(event.toolName) || event.toolName === target ? event.toolName : "other";
      const item = calls.get(name) ?? zero();
      item.calls++;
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
      const duration = event.durationMs ?? (started === undefined ? 0 : performance.now() - started);
      item.durationMs += Math.max(0, Math.round(duration));
      calls.set(name, item);
    },
    finish() {
      if (active.size) throw new Error("Incomplete tool execution telemetry.");
      if (target && !registered.size) throw new Error("Missing tool registration telemetry.");
      return { toolUsage: Object.fromEntries(calls), ...(target && { targetRegistered: registered.has(target) }) };
    },
  };
}

export function addToolUsage(totals, usage) {
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) throw new Error("Missing tool measurements.");
  for (const [name, item] of Object.entries(usage)) {
    if (!item || !counters.every(key => Number.isSafeInteger(item[key]) && item[key] >= 0)
      || !item.calls || item.errors > item.calls || item.nested > item.calls) throw new Error("Invalid tool measurements.");
    const total = totals.get(name) ?? zero();
    for (const key of counters) total[key] += item[key];
    totals.set(name, total);
  }
}

export function toolGrade({ target, phase, maxTargetCalls }, row) {
  if (!target) return row.correct;
  if (typeof row.targetRegistered !== "boolean") throw new Error(`Missing registration evidence for ${target}.`);
  const usage = row.toolUsage[target] ?? zero();
  if (!row.correct || !row.targetRegistered) return false;
  if (phase === "discrimination") return usage.calls === 0;
  if (phase === "efficiency") return usage.errors === 0 && usage.calls > 0 && usage.calls <= (maxTargetCalls ?? 1);
  return usage.calls > usage.errors;
}
