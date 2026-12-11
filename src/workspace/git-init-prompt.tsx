import { GitBranch } from "lucide-react";
import { useEffect, useRef } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

/** Matches `NOT_GIT_REPOSITORY` in `src-tauri/src/workspace.rs`. */
const notGitRepository = "This folder isn't a Git repository yet.";

/** Whether opening a folder failed only because it has no Git repository. */
export function needsGitInit(message: string | null) {
  return message?.endsWith(notGitRepository) ?? false;
}

/** Asks before ARMETIQ runs `git init` in a folder it is opening. */
export function GitInitPrompt({
  busy,
  onInit,
  onCancel,
}: {
  busy: boolean;
  onInit: () => void;
  onCancel: () => void;
}) {
  // Focus the choice so Enter initializes Git.
  const initButton = useRef<HTMLButtonElement>(null);
  useEffect(() => initButton.current?.focus(), []);
  return (
    <Alert>
      <GitBranch aria-hidden="true" />
      <AlertTitle>This folder isn't a Git repository</AlertTitle>
      <AlertDescription className="text-xs leading-5">
        ARMETIQ uses Git to track changes, branches and checkouts. Initialize
        Git here to open it.
      </AlertDescription>
      <div className="col-start-2 mt-2 flex gap-2">
        <Button ref={initButton} size="sm" disabled={busy} onClick={onInit}>
          Initialize Git
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </Alert>
  );
}
