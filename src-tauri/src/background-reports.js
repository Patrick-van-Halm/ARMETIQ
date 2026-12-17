import { redactTranscriptValue } from "./transcript-redaction.js";

// The UI reads background worker reports from this custom message type.
const reportType = "armetiq-subagent";
const coalesceMs = 75;

// Delivers background workers' reports to the orchestrator at its next turn boundary, or starts a
// turn when it is idle. While `working()` is true, the run stays open at its final turn.
export function reportDelivery(pi, { working, stopAll, onSettled, coalesce = false }) {
  // Reports the orchestrator has not seen yet, and whether its run is in progress.
  const reports = [];
  let running = false;
  let closed = false;
  let wake;
  let timer;
  const message = ({ content, details }) => redactTranscriptValue({ customType: reportType, content, display: true, details });
  const cancelTimer = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const takeReports = () => {
    cancelTimer();
    return reports.splice(0);
  };
  const flush = () => {
    if (running || wake) {
      cancelTimer();
      wake?.();
      return;
    }
    const pending = takeReports();
    // Preserve each report as a separate message; append earlier reports before starting one turn.
    const trigger = coalesce ? pending.findLastIndex(({ status }) => status !== "stopped") : -1;
    for (const [index, report] of pending.entries()) {
      // Stopping a worker should not restart the orchestrator.
      const options = report.status === "stopped" ? { deliverAs: "nextTurn" } : { triggerTurn: !coalesce || index === trigger };
      pi.sendMessage(message(report), options);
    }
  };
  const deliver = (report) => {
    if (closed) return;
    reports.push(report);
    // Only successful completions can wait, and only while another worker is still working.
    if (coalesce && report.status === "finished" && working()) {
      if (!running || wake) timer ??= setTimeout(flush, coalesceMs);
      return;
    }
    flush();
  };
  const takeEntries = () => takeReports().map((report) => ({ type: "custom_message", ...message(report) }));

  pi.on("agent_start", () => {
    running = true;
  });
  // At the final turn, keep the run open until a working worker reports, the user steers, or Stop.
  pi.on("turn_end", async (event, ctx) => {
    if (!event.toolResults.length && !reports.length && working() && !ctx.hasPendingMessages() && ctx.signal && !ctx.signal.aborted) {
      const { promise, resolve } = Promise.withResolvers();
      wake = resolve;
      ctx.signal.addEventListener("abort", resolve, { once: true });
      await promise;
      ctx.signal.removeEventListener("abort", resolve);
      wake = undefined;
    }
    const entries = takeEntries();
    return entries.length ? { entries: [...event.entries, ...entries], continue: true } : undefined;
  });
  pi.on("input", (event) => {
    if (event.streamingBehavior) wake?.();
  });
  pi.on("agent_before_settle", (event) => {
    const entries = takeEntries();
    return entries.length ? { entries: [...event.entries, ...entries], continue: true } : undefined;
  });
  pi.on("agent_settled", (event) => {
    running = false;
    if (closed) return;
    if (event.aborted) {
      stopAll();
      for (const report of takeReports()) pi.sendMessage(message(report), { deliverAs: "nextTurn" });
    } else {
      flush();
    }
    onSettled?.();
  });
  if (coalesce) {
    pi.on("session_shutdown", () => {
      closed = true;
      wake?.();
      for (const report of takeReports()) pi.sendMessage(message(report), { triggerTurn: false });
    });
  }
  return deliver;
}
