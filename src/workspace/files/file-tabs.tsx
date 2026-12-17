import { cn } from "cn";
import {
  ArrowLeft,
  ArrowRight,
  Maximize2,
  Minimize2,
  PanelRightClose,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { HoverCard } from "@/components/ui/hover-card";
import { ShortcutIconButton } from "@/components/ui/shortcut-icon-button";
import type { WorkspaceFiles } from "./workspace-files";

export function FileTabs({
  files,
  dirty,
  expanded,
  onToggleExpand,
}: {
  files: WorkspaceFiles;
  dirty: string[];
  expanded: boolean;
  onToggleExpand: () => void;
}) {
  return (
    <div className="flex h-9 shrink-0 items-center gap-0.5 border-b border-border bg-muted/30 px-1">
      <ShortcutIconButton
        label={
          expanded
            ? "Show the chat beside the file"
            : "Expand file over the chat"
        }
        hoverLabel={expanded ? "Show chat" : "Expand"}
        shortcut="Ctrl+Shift+E"
        align="start"
        aria-keyshortcuts="Control+Shift+E"
        aria-pressed={expanded}
        onClick={onToggleExpand}
      >
        {expanded ? (
          <Minimize2 aria-hidden="true" />
        ) : (
          <Maximize2 aria-hidden="true" />
        )}
      </ShortcutIconButton>
      <ShortcutIconButton
        label="Back to previous file"
        hoverLabel="Back"
        shortcut="Alt+Left"
        align="start"
        aria-keyshortcuts="Alt+ArrowLeft"
        disabled={!files.canBack}
        onClick={() => files.step(-1)}
      >
        <ArrowLeft aria-hidden="true" />
      </ShortcutIconButton>
      <ShortcutIconButton
        label="Forward to next file"
        hoverLabel="Forward"
        shortcut="Alt+Right"
        align="start"
        aria-keyshortcuts="Alt+ArrowRight"
        disabled={!files.canForward}
        onClick={() => files.step(1)}
      >
        <ArrowRight aria-hidden="true" />
      </ShortcutIconButton>
      <nav
        aria-label="Open files"
        className="flex h-full min-w-0 flex-1 items-stretch overflow-x-auto"
      >
        {files.tabs.map((path) => (
          <div
            key={path}
            className={cn(
              "flex min-w-20 shrink-0 items-center border-r border-border",
              path === files.path && "bg-background",
            )}
          >
            <HoverCard content={path}>
              <Button
                size="sm"
                variant="ghost"
                aria-current={path === files.path ? "page" : undefined}
                onClick={() => files.open(path)}
                className="max-w-40 gap-1.5 rounded-r-none px-2 font-mono text-xs"
              >
                {dirty.includes(path) && (
                  <span
                    className="size-1.5 shrink-0 rounded-full bg-primary"
                    aria-hidden="true"
                  />
                )}
                <span className="truncate">{path.split("/").at(-1)}</span>
                {dirty.includes(path) && (
                  <span className="sr-only">Unsaved</span>
                )}
              </Button>
            </HoverCard>
            <HoverCard
              content={
                dirty.includes(path)
                  ? "Close tab and keep unsaved changes"
                  : "Close tab"
              }
            >
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={`Close ${path}`}
                onClick={() => files.close(path)}
              >
                <X aria-hidden="true" />
              </Button>
            </HoverCard>
          </div>
        ))}
      </nav>
      <HoverCard content="Collapse preview and keep tabs" align="end">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Collapse file preview"
          onClick={files.hidePreview}
        >
          <PanelRightClose aria-hidden="true" />
        </Button>
      </HoverCard>
    </div>
  );
}
