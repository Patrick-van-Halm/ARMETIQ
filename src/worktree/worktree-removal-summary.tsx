import { FolderX, GitBranch, MessageSquare } from "lucide-react";
import { Checkbox } from "../components/ui/checkbox";
import { Label } from "../components/ui/label";
import type { WorktreeRemoval } from "./pi-worktrees";

export function WorktreeRemovalSummary({
  removal,
  stack,
  clearConversations,
  pending,
  onClearConversationsChange,
}: {
  removal: WorktreeRemoval;
  stack: boolean;
  clearConversations: boolean;
  pending: boolean;
  onClearConversationsChange: (value: boolean) => void;
}) {
  const sessionCount = removal.sessions;
  const sessionNoun = sessionCount === 1 ? "session" : "sessions";
  const sessionTotal = sessionCount === undefined ? "its" : sessionCount;
  return (
    <>
      <div id="worktree-removal-help" className="space-y-3 text-sm">
        <p className="wrap-anywhere">
          <strong className="font-medium">{removal.label}</strong>
          {!stack && (
            <span className="mt-0.5 block font-mono text-xs text-muted-foreground">
              {removal.path}
            </span>
          )}
        </p>
        <ul className="space-y-1.5 text-muted-foreground">
          <li className="flex gap-2">
            <FolderX aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            {removal.action === "cleanup"
              ? "The folder is already gone. This removes it from Git and the sidebar."
              : stack
                ? "Deletes the group’s worktree folders. You’ll be asked before discarding local changes."
                : "Deletes the worktree folder from disk."}
          </li>
          {removal.branch && (
            <li className="flex gap-2">
              <GitBranch
                aria-hidden="true"
                className="mt-0.5 size-4 shrink-0"
              />
              <span className="min-w-0 wrap-anywhere">
                {stack ? "Keeps each repository’s branch" : "Keeps the branch"}{" "}
                <code className="font-mono text-foreground">
                  {removal.branch}
                </code>
                .
              </span>
            </li>
          )}
          <li className="flex gap-2">
            <MessageSquare
              aria-hidden="true"
              className="mt-0.5 size-4 shrink-0"
            />
            {sessionCount === 0
              ? "Has no saved sessions."
              : clearConversations
                ? `Permanently deletes ${sessionTotal} saved ${sessionNoun}.`
                : `Keeps ${sessionTotal} saved ${sessionNoun} in Archived.`}
          </li>
        </ul>
      </div>
      {sessionCount !== 0 && (
        <Label className="font-normal">
          <Checkbox
            checked={clearConversations}
            disabled={pending}
            onCheckedChange={(checked) =>
              onClearConversationsChange(checked === true)
            }
          />
          Delete the sessions permanently instead
        </Label>
      )}
    </>
  );
}
