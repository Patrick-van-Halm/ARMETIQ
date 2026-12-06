import { RefreshCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { FileChange } from "./file-actions";
import { FileTree } from "./file-tree";

/** Side pane with the workspace file tree; the open file shows in the chat area. */
export function FilesPane({
  sessionId,
  processId,
  openFile,
  onOpenFile,
  readOnly,
  onChange,
  refresh,
  onRefresh,
  onClose,
}: {
  sessionId: string;
  processId: string;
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
          className="ml-auto"
          aria-label="Refresh files"
          title="Refresh files"
          onClick={onRefresh}
        >
          <RefreshCw aria-hidden="true" />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Close files"
          title="Close (Ctrl+E)"
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <FileTree
          sessionId={sessionId}
          processId={processId}
          refresh={refresh}
          openFile={openFile}
          onOpenFile={onOpenFile}
          readOnly={readOnly}
          onChange={onChange}
        />
      </div>
    </aside>
  );
}
