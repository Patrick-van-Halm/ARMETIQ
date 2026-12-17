import { invoke } from "@tauri-apps/api/core";
import { cn } from "cn";
import { ChevronRight } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { ExtendingText } from "@/components/ui/extending-text";
import { HoverCard } from "@/components/ui/hover-card";
import { useToast } from "../../components/ui/toast";

export type FileDiff = {
  path: string;
  added: number;
  deleted: number;
  truncated?: boolean;
  moreFiles?: boolean;
};

export type GitChanges = {
  files: FileDiff[];
  failures: { label: string; detail: string }[];
  omitted: string[];
};

const emptyChanges: GitChanges = { files: [], failures: [], omitted: [] };

/** Uncommitted Git changes in the workspace; reloads on `refresh` and window focus. */
export function useGitChanges(
  workspaceRoot: string | undefined,
  refresh: number,
  stackMember: string | null,
): GitChanges {
  const [result, setResult] = useState<{
    root: string;
    stackMember: string | null;
    changes: GitChanges;
  }>();
  const [focused, setFocused] = useState(0);
  const toast = useToast();
  useEffect(() => {
    const onFocus = () => setFocused((n) => n + 1);
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh and focus are reload triggers.
  useEffect(() => {
    if (!workspaceRoot) return;
    let current = true;
    void invoke<GitChanges>("workspace_git_changes", {
      workspaceRoot,
      stackMember,
    }).then(
      (changes) => {
        if (!current) return;
        toast.dismiss("workspace-git-changes");
        setResult({ root: workspaceRoot, stackMember, changes });
      },
      () => {
        if (!current) return;
        toast.show({
          id: "workspace-git-changes",
          tone: "error",
          message: "Could not load Git changes.",
        });
      },
    );
    return () => {
      current = false;
    };
  }, [workspaceRoot, stackMember, refresh, focused, toast]);
  return result &&
    result.root === workspaceRoot &&
    result.stackMember === stackMember
    ? result.changes
    : emptyChanges;
}

export function diffTotals(files: Iterable<FileDiff>) {
  let added = 0;
  let deleted = 0;
  for (const file of files) {
    added += file.added;
    deleted += file.deleted;
  }
  return { added, deleted };
}

export function DiffStat({
  added,
  deleted,
  separator = " ",
  partial,
  className,
}: {
  added: number;
  deleted: number;
  separator?: string;
  partial?: boolean | undefined;
  className?: string;
}) {
  return (
    <HoverCard
      content={`${partial ? "Partial totals: " : ""}${added} lines added, ${deleted} lines deleted`}
    >
      <span className={cn("shrink-0 text-xs tabular-nums", className)}>
        <span className="text-success">+{added}</span>
        {separator}
        <span className="text-destructive">−{deleted}</span>
      </span>
    </HoverCard>
  );
}

/** "3 files changed +12 / −4" above the composer; expands into the file list. */
export function ChangeSummary({
  files,
  onOpenFile,
  reply = false,
  className = "mb-2",
}: {
  reply?: boolean;
  files: FileDiff[];
  onOpenFile?: ((path: string) => void) | undefined;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  if (!files.length) return null;
  const { added, deleted } = diffTotals(files);
  const moreFiles = files.some((file) => file.moreFiles);
  const partial = moreFiles || files.some((file) => file.truncated);
  return (
    <div className={cn("text-xs text-muted-foreground", className)}>
      <HoverCard content={open ? "Hide changed files" : "Show changed files"}>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={listId}
          className={cn(
            "flex max-w-full min-w-0 items-center whitespace-nowrap rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            reply
              ? "min-h-8 w-full gap-2 px-2 hover:bg-accent/60 focus-visible:ring-inset"
              : "-ml-1 gap-1.5 px-1 py-0.5 hover:bg-muted/60 hover:text-foreground",
          )}
          onClick={() => setOpen((value) => !value)}
        >
          <ChevronRight
            aria-hidden="true"
            className={cn("size-3.5 transition-transform", open && "rotate-90")}
          />
          {reply && (
            <span className="shrink-0 font-medium text-foreground">
              Changes
            </span>
          )}
          <span className={cn("min-w-0 truncate", reply && "flex-1 text-left")}>
            {files.length}
            {moreFiles ? "+" : ""}{" "}
            {reply
              ? files.length === 1
                ? "file"
                : "files"
              : `uncommitted ${files.length === 1 ? "file" : "files"}`}
          </span>
          <DiffStat
            added={added}
            deleted={deleted}
            separator={reply ? " " : " / "}
            partial={partial}
          />
        </button>
      </HoverCard>
      {open && (
        <ul
          id={listId}
          aria-label="Changed files"
          className={cn("max-h-48 overflow-y-auto", reply ? "pb-1" : "mt-1")}
        >
          {files.map((file) => (
            <li key={file.path}>
              <button
                type="button"
                disabled={!onOpenFile}
                aria-label={onOpenFile ? `Open ${file.path}` : undefined}
                className={cn(
                  "flex h-6 w-full min-w-0 items-center gap-2 rounded-md text-left",
                  "enabled:hover:bg-muted/60 enabled:hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                  reply ? "pr-2 pl-7.5" : "pr-1 pl-6",
                )}
                onClick={() => onOpenFile?.(file.path)}
              >
                <span className="min-w-0 flex-1" dir="rtl">
                  <ExtendingText>
                    <bdi>{file.path}</bdi>
                  </ExtendingText>
                </span>
                <DiffStat
                  added={file.added}
                  deleted={file.deleted}
                  partial={file.truncated}
                />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
