import { RefreshCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { RevealLabel } from "@/components/ui/reveal-label";
import type { FileChange } from "./file-actions";
import { FileTree } from "./file-tree";
import type { FileDiff } from "./git-changes";

/** Side pane with the workspace file tree; the open file shows in the chat area. */
export function FilesPane({
  workspaceRoot,
  openFile,
  onOpenFile,
  readOnly,
  onChange,
  refresh,
  onRefresh,
  onClose,
  changes,
  stack,
}: {
  changes: FileDiff[];
  stack: boolean;
  workspaceRoot: string;
  openFile: string | null;
  onOpenFile: (path: string) => void;
  readOnly: boolean;
  onChange: (change?: FileChange) => void;
  refresh: number;
  onRefresh: () => void;
  onClose: () => void;
}) {
  return (
    <aside
      aria-label="Files"
      className="flex min-h-0 w-[min(18rem,40%)] shrink-0 flex-col border-l border-border"
    >
      <div className="flex h-12 shrink-0 items-center gap-1 border-b border-border pr-2 pl-4">
        <h2 className="text-sm font-semibold">Files</h2>
        <Button
          size="icon-sm"
          variant="ghost"
          className="group/reveal relative hover:z-10 focus-visible:z-10 ml-auto"
          aria-label="Refresh files"
          onClick={onRefresh}
        >
          <RevealLabel className="pr-9">Refresh files</RevealLabel>
          <RefreshCw aria-hidden="true" className="relative" />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Close files"
          aria-keyshortcuts="Control+E"
          onClick={onClose}
          className="group/reveal relative hover:z-10 focus-visible:z-10"
        >
          <RevealLabel className="pr-9">
            Close files{" "}
            <span className="font-normal text-muted-foreground">Ctrl+E</span>
          </RevealLabel>
          <X aria-hidden="true" className="relative" />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <FileTree
          workspaceRoot={workspaceRoot}
          refresh={refresh}
          openFile={openFile}
          onOpenFile={onOpenFile}
          readOnly={readOnly}
          onChange={onChange}
          changes={changes}
          stack={stack}
        />
      </div>
    </aside>
  );
}
