import { redactTranscriptValue } from "./transcript-redaction.js";

// The UI reads background worker reports from this custom message type.
const reportType = "armetiq-subagent";

// Delivers background workers' reports to the orchestrator at its next turn boundary, or starts a
// turn when it is idle. While `working()` is true, the run stays open at its final turn.
export function reportDelivery(pi, { working, stopAll }) {
  // Reports the orchestrator has not seen yet, and whether its run is in progress.
  const reports = [];
  let running = false;
  let wake;
  const message = ({ content, details }) => redactTranscriptValue({ customType: reportType, content, display: true, details });
  const takeEntries = () => reports.splice(0).map((report) => ({ type: "custom_message", ...message(report) }));
  const deliver = (report) => {
    if (running || wake) {
      reports.push(report);
      wake?.();
    } else {
      // A worker the user stopped should not restart the orchestrator; its report waits for the next prompt.
      pi.sendMessage(message(report), report.status === "stopped" ? { deliverAs: "nextTurn" } : { triggerTurn: true });
    }
  };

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
    if (event.aborted) stopAll();
    for (const pending of reports.splice(0)) {
      if (event.aborted) pi.sendMessage(message(pending), { deliverAs: "nextTurn" });
      else deliver(pending);
    }
  });
  return deliver;
}
