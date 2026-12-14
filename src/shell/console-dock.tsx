import { Suspense } from "react";
import { Button } from "../components/ui/button";
import type { StackMember } from "../engine/pi-events";
import type { ConsoleRun } from "../workspace/console/console-task";
import { ConsolePane, Opening } from "./lazy-panes";

/** Terminal area: a repository picker for stacks, plus one mounted shell per opened workspace. */
export function ConsoleDock({
  open,
  members,
  root,
  runs,
  onPickMember,
  onToggle,
}: {
  open: boolean;
  members: readonly StackMember[] | undefined;
  root: string | undefined;
  runs: ReadonlyMap<string, ConsoleRun | undefined>;
  onPickMember: (label: string) => void;
  onToggle: () => void;
}) {
  return (
    <>
      {open && members && !root && (
        <div className="flex items-center gap-2 border-t border-border px-4 py-2 text-sm">
          <label htmlFor="terminal-repo">Terminal</label>
          <select
            id="terminal-repo"
            className="h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-2"
            value=""
            onChange={(event) => onPickMember(event.target.value)}
          >
            <option value="" disabled>
              Choose a repository…
            </option>
            {members.map(({ label, environment }) => (
              <option key={label} value={label}>
                {label} · {environment}
              </option>
            ))}
          </select>
          <Button size="sm" variant="ghost" onClick={onToggle}>
            Close
          </Button>
        </div>
      )}
      {/* Keep each opened workspace mounted so switching doesn't stop its shells. */}
      {Array.from(runs, ([cwd, run]) => (
        <div
          key={cwd}
          hidden={!open || cwd !== root}
          className="h-[clamp(8rem,29%,18rem)] shrink-0"
        >
          <Suspense fallback={<Opening what="terminal" />}>
            <ConsolePane
              visible={open && cwd === root}
              cwd={cwd}
              onHide={onToggle}
              run={run}
            />
          </Suspense>
        </div>
      ))}
    </>
  );
}
