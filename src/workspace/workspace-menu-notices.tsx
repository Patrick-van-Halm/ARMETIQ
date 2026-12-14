import { Button } from "../components/ui/button";
import { InlineError } from "../components/ui/inline-error";
import { isSshFolder } from "../display-path";
import { GitInitPrompt } from "./git-init-prompt";

export type MenuFailure = { message: string; folder: string | null };

export function WorkspaceMenuNotices({
  busy,
  failure,
  gitInit,
  onInitGit,
  onCancelGitInit,
  onForgetFolder,
  onLocate,
}: {
  busy: boolean;
  failure: MenuFailure | null;
  gitInit: string | null;
  onInitGit: () => void;
  onCancelGitInit: () => void;
  onForgetFolder: (folder: string) => void;
  onLocate: (folder: string) => void;
}) {
  const folder = failure?.folder;
  return (
    <>
      {gitInit && (
        <div className="shrink-0 px-2 pb-2">
          <GitInitPrompt
            busy={busy}
            onInit={onInitGit}
            onCancel={onCancelGitInit}
          />
        </div>
      )}
      {failure && (
        <div className="shrink-0 px-2 pb-2">
          <InlineError
            compact
            message={failure.message}
            action={
              folder
                ? {
                    label: "Forget folder",
                    onClick: () => onForgetFolder(folder),
                  }
                : undefined
            }
          />
          {folder && !isSshFolder(folder) && (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => onLocate(folder)}
            >
              Locate folder…
            </Button>
          )}
        </div>
      )}
    </>
  );
}
