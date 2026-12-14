import type { ToolActivity } from "../engine/pi-events";

export function checkVerdict(item: ToolActivity) {
  if (item.status !== "Finished") return item.status;
  if (item.checkExit !== undefined)
    return item.checkExit === 0 ? "Passed" : "Failed";
  // Older transcripts may contain only the check runner's exit header.
  const exit = /^Exit (-?\d+) · /.exec(item.output ?? "");
  if (!exit) return "Result unavailable";
  return exit[1] === "0" ? "Passed" : "Failed";
}

export function checkCommand({ args }: ToolActivity) {
  if (typeof args?.command === "string") return args.command;
  if (typeof args?.program !== "string") return "check";
  const argv = Array.isArray(args.args) ? args.args : [];
  return [args.program, ...argv]
    .map((arg) =>
      typeof arg === "string" && /^\S+$/.test(arg) ? arg : JSON.stringify(arg),
    )
    .join(" ");
}

export type CheckGroup = {
  command: string;
  /** Runs in original order; the last entry is the latest try. */
  runs: ToolActivity[];
  last: ToolActivity;
};

/** Groups runs by their exact command text, ordered by first appearance. */
export function groupChecks(checks: ToolActivity[]): CheckGroup[] {
  const groups = new Map<string, ToolActivity[]>();
  for (const item of checks) {
    const key = checkCommand(item);
    const runs = groups.get(key);
    if (runs) runs.push(item);
    else groups.set(key, [item]);
  }
  return [...groups].flatMap(([command, runs]) => {
    const last = runs[runs.length - 1];
    return last ? [{ command, runs, last }] : [];
  });
}
