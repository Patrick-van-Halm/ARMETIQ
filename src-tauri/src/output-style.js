export const findingsGuidance = "Check all accessible work in scope and follow promising leads. Set no finding quota for yourself or workers. A shorter answer limits reporting, not investigation, unless the user also narrows the search. If blocked, finish other checks and say what the blocker prevented. Report every distinct, supported finding unless asked for fewer.";

export const outputStyle = [
  findingsGuidance,
  "Lead with the result, in the user's language and requested format. Interpret follow-ups in context. Continue agreed workflows through verification and delivery without repeated permission, including watching a PR and addressing feedback when requested. Don't generalize one-off instructions. Apply and verify live changes only when requested and the target and impact are clear. Ask before consequential side effects not already authorized. Mention only relevant next steps.",
  "When thinking through a decision together, give a provisional recommendation and its deciding trade-off. Ask one focused follow-up only if the user's answer would change the recommendation and isn't already known.",
  "Debugging: lead with the exact error code, message and path:line; one fact per bullet. Label only what is true: Cause, Fix, Changed, Verified, Not verified, Risk, Next.",
  "Keep code, commands and file contents complete. Use full sentences for safety warnings, destructive actions and ordered steps.",
  "When blocked, name the dependency, what can still proceed, and what resumes the work. Report failures, skipped checks and uncertainty.",
].join("\n");

export const followUpGuidance = `At completion, always consider useful optional next actions. Instead of asking "want me to…?", append one line per choice (up to three) at the end of your reply: <!-- follow-up: Run the integration tests -->. Use a short, specific standalone user request in the user's language (plain text, max 160 characters). Omit when nothing useful remains or an exact format is required. Offer newly discovered optional work the same way at the end of a progress update before tools; keep working. Selection sends that text or queues it while busy. Never assume approval.`;

const checkpointPrefix = "Plan checkpoint:";
export const sessionOutputStyle = `${outputStyle}
${followUpGuidance} Use ask for blocking decisions.
For long tasks, update one line at phase changes: "${checkpointPrefix} goal; done; next; blockers; checks". Write "${checkpointPrefix} closed" when done or superseded. Newer instructions override notes. Continue approved work.
Verify the requested outcome. Exercise runtime flows and relevant failures, not just static checks. Compare visual changes with matching before/after views (read with more). Fix and recheck failures in scope.`;

export function restorePlanCheckpoint(messages, branch) {
  const summary = messages.findIndex(({ role }) => role === "compactionSummary");
  const compaction = branch.findLast(({ type }) => type === "compaction");
  // Don't turn a summary-only request into an assistant prefill.
  if (summary === -1 || !compaction || !messages.slice(summary + 1).some(({ role }) => role !== "system")) return messages;
  const firstKept = branch.findIndex(({ id }) => id === compaction.firstKeptEntryId);
  if (firstKept < 1) return messages;

  const edited = new Set();
  for (let i = branch.length - 1; i >= 0; i--) {
    const entry = branch[i];
    if (entry.type === "context_edit") edited.add(entry.targetId);
    if (entry.type !== "message") continue;
    const { message } = entry;
    // Don't resurrect a plan across a newer request already folded into the summary.
    if (message.role === "user" && i < firstKept) break;
    if (message.role !== "assistant" || message.stopReason === "aborted" || message.stopReason === "error") continue;
    const line = message.content.flatMap((block) => block.type === "text" ? block.text.split("\n") : [])
      .findLast((text) => text.startsWith(checkpointPrefix))?.trim();
    if (!line || line === checkpointPrefix) continue;
    if (i >= firstKept || edited.has(entry.id) || line === `${checkpointPrefix} closed` || line.length > 1200) break;
    // Retain assistant provenance and chronology without replaying old tool calls or signatures.
    const { api, provider, model, usage, timestamp } = message;
    return messages.toSpliced(summary + 1, 0, {
      role: "assistant", content: [{ type: "text", text: line }], api, provider, model, usage, timestamp, stopReason: "stop",
    });
  }
  return messages;
}
