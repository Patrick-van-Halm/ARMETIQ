import { FileSearch, RefreshCw, SaveAll, Search, X } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { HoverCard } from "@/components/ui/hover-card";
import { InlineError } from "@/components/ui/inline-error";
import type { FileChange } from "./file-actions";
import { saveAllFileDrafts, useDirtyFilePaths } from "./file-draft";
import { FileFinder, type FinderMode } from "./file-finder";
import { fileStateLoadError, subscribeFileState } from "./file-storage";
import { FileTree } from "./file-tree";
import type { GitChanges } from "./git-changes";

import { useWorkspaceFiles } from "./workspace-files";

/** Side pane with the workspace file tree; the open file shows in the chat area. */
export function FilesPane({
  workspaceRoot,
  openFile,
  openQuick = 0,
  onQuickOpenHandled,
  onOpenFile,
  readOnly,
  onChange,
  refresh,
  onRefresh,
  onClose,
  changes,
  stack,
  stackMember,
}: {
  changes: GitChanges;
  stack: boolean;
  stackMember: string | null;
  workspaceRoot: string;
  openFile: string | null;
  openQuick?: number;
  onQuickOpenHandled?: () => void;
  onOpenFile: (path: string) => void;
  readOnly: boolean;
  onChange: (change?: FileChange) => void;
  refresh: number;
  onRefresh: () => void;
  onClose: () => void;
}) {
  const files = useWorkspaceFiles(workspaceRoot);
  const dirty = useDirtyFilePaths(workspaceRoot);
  const recoveryError = useSyncExternalStore(
    subscribeFileState,
    fileStateLoadError,
    fileStateLoadError,
  );
  const [savingAll, setSavingAll] = useState(false);
  const [failures, setFailures] = useState<string[]>([]);
  const saveAll = async () => {
    setSavingAll(true);
    try {
      setFailures(await saveAllFileDrafts(workspaceRoot));
      onRefresh();
    } finally {
      setSavingAll(false);
    }
  };
  const [request, setRequest] = useState(0);
  const [mode, setMode] = useState<FinderMode | null>(null);
  if (openQuick !== request) {
    setRequest(openQuick);
    if (openQuick > 0) setMode("paths");
  }
  useEffect(() => {
    if (openQuick > 0) onQuickOpenHandled?.();
  }, [openQuick, onQuickOpenHandled]);
  return (
    <aside
      aria-label="Files"
      className="flex min-h-0 w-[min(18rem,40%)] shrink-0 flex-col border-l border-border"
    >
      <div className="flex h-12 shrink-0 items-center gap-1 border-b border-border pr-2 pl-4">
        <h2 className="mr-auto text-sm font-semibold">Files</h2>
        {dirty.length > 0 && (
          <HoverCard
            content={<>Save all ({dirty.length} unsaved)</>}
            align="end"
          >
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={`Save all (${dirty.length} unsaved)`}
              className="relative"
              disabled={savingAll}
              onClick={() => void saveAll()}
            >
              <SaveAll aria-hidden="true" />
            </Button>
          </HoverCard>
        )}
        <HoverCard
          content={
            <>
              Quick open{" "}
              <span className="font-normal text-muted-foreground">Ctrl+P</span>
            </>
          }
          align="end"
        >
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Quick open"
            aria-keyshortcuts="Control+P Meta+P"
            className="relative"
            onClick={() => setMode("paths")}
          >
            <FileSearch aria-hidden="true" />
          </Button>
        </HoverCard>
        <HoverCard content={"Search workspace text"} align="end">
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Search workspace text"
            className="relative"
            onClick={() => setMode("contents")}
          >
            <Search aria-hidden="true" />
          </Button>
        </HoverCard>
        <HoverCard content={"Refresh files"} align="end">
          <Button
            size="icon-sm"
            variant="ghost"
            className="relative ml-auto"
            aria-label="Refresh files"
            onClick={onRefresh}
          >
            <RefreshCw aria-hidden="true" />
          </Button>
        </HoverCard>
        <HoverCard
          content={
            <>
              Close files{" "}
              <span className="font-normal text-muted-foreground">Ctrl+E</span>
            </>
          }
          align="end"
        >
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Close files"
            aria-keyshortcuts="Control+E"
            onClick={onClose}
            className="relative"
          >
            <X aria-hidden="true" />
          </Button>
        </HoverCard>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {changes.omitted.length > 0 && (
          <p className="break-words px-4 py-2 text-xs text-muted-foreground">
            Git changes not checked for {changes.omitted.join(", ")}. Select a
            repository to check its changes.
          </p>
        )}
        {changes.failures.length > 0 && (
          <div className="px-4 py-2">
            <InlineError
              compact
              message="Some Git changes could not load."
              detail={changes.failures
                .map(({ label, detail }) => `${label}: ${detail}`)
                .join("\n")}
            />
          </div>
        )}
        <FileTree
          key={stackMember}
          workspaceRoot={workspaceRoot}
          refresh={refresh}
          openFile={
            !stackMember || openFile?.startsWith(`${stackMember}/`)
              ? openFile
              : null
          }
          onOpenFile={onOpenFile}
          readOnly={readOnly}
          onChange={onChange}
          changes={changes.files}
          stack={stack}
          stackMember={stackMember}
        />
      </div>
      {recoveryError && (
        <p
          role="alert"
          className="border-t border-border p-2 text-xs text-destructive"
        >
          Could not load previous file history or drafts.
        </p>
      )}
      {failures.some((path) => dirty.includes(path)) && (
        <div className="border-t border-border p-2">
          <InlineError
            compact
            message="Some files could not be saved."
            detail={failures.filter((path) => dirty.includes(path)).join(", ")}
            action={{
              label: "Open file",
              onClick: () =>
                files.open(failures.find((path) => dirty.includes(path)) ?? ""),
            }}
          />
        </div>
      )}
      {mode && (
        <FileFinder
          key={mode}
          workspaceRoot={workspaceRoot}
          stackMember={stackMember}
          mode={mode}
          setMode={setMode}
          recent={files.recent}
          onOpen={files.open}
        />
      )}
    </aside>
  );
}
