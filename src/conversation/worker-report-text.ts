/** A worker report delivered as plain message text, e.g. "Subagent 8 (Claude Sonnet 5.5) finished:\n…". */
export type WorkerReportText = {
  id: string;
  model: string | undefined;
  outcome: string;
  body: string;
};

const pattern =
  /^Subagent (\d+)(?: \(([^)]*?)(?:; case "[^"]*")?\))?(?: (finished|paused with a question):|:)\s*/;

export function parseWorkerReportText(text: string): WorkerReportText | null {
  const match = pattern.exec(text);
  if (!match) return null;
  const [head, id = "", model, outcome] = match;
  const body = text.slice(head.length).trim();
  // Typed messages can start with "Subagent 3:"; only ARMETIQ's own report shapes collapse.
  if (!(model && outcome) && !body.startsWith("The subagent ")) return null;
  return {
    id,
    model: model || undefined,
    outcome: outcome ?? "stopped",
    body,
  };
}
