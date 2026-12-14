import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HoverCard } from "@/components/ui/hover-card";
import type { StackFileMember } from "../files/file-links";
import { CodeGraphView } from "./code-graph-view";
import type { GraphContextItem } from "./graph-context";

export function CodeGraphPane({
  workspaceRoot,
  stackMembers,
  selected,
  clearRequest,
  onSelectionChange,
  onClose,
}: {
  workspaceRoot: string;
  stackMembers?: readonly StackFileMember[] | undefined;
  selected: GraphContextItem[];
  /** Changes when the selection was sent, so the graph clears it. */
  clearRequest: number;
  onSelectionChange: (items: GraphContextItem[]) => void;
  onClose: () => void;
}) {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-3 border-b border-border pr-2 pl-4">
        <h1 className="text-sm font-semibold">Code Graph</h1>
        <HoverCard
          content={
            <>
              Close Code Graph{" "}
              <span className="font-normal text-muted-foreground">Ctrl+G</span>
            </>
          }
          align="end"
        >
          <Button
            size="icon-sm"
            variant="ghost"
            className="relative ml-auto"
            aria-label="Close Code Graph"
            aria-keyshortcuts="Control+G"
            onClick={onClose}
          >
            <X aria-hidden="true" />
          </Button>
        </HoverCard>
      </div>
      <div className="min-h-0 flex-1">
        <CodeGraphView
          workspaceRoot={workspaceRoot}
          stackMembers={stackMembers}
          clearRequest={clearRequest}
          onSelectionChange={onSelectionChange}
          selected={selected}
        />
      </div>
    </div>
  );
}
