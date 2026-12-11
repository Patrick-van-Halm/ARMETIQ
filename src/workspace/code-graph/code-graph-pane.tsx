import { X } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Button } from "@/components/ui/button";
import { RevealLabel } from "@/components/ui/reveal-label";
import type { DiscussContext } from "../../conversation/discuss-composer";
import { CodeGraphView } from "./code-graph-view";
import type { GraphContextItem } from "./graph-context";

export function CodeGraphPane({
  onClose,
  composer,
}: {
  onClose: () => void;
  composer: (context: DiscussContext) => ReactNode;
}) {
  const [items, setItems] = useState<GraphContextItem[]>([]);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-3 border-b border-border pr-2 pl-4">
        <h1 className="text-sm font-semibold">Code Graph</h1>
        <Button
          size="icon-sm"
          variant="ghost"
          className="group/reveal relative hover:z-10 focus-visible:z-10 ml-auto"
          aria-label="Close Code Graph"
          aria-keyshortcuts="Control+G"
          onClick={onClose}
        >
          <RevealLabel className="pr-9">
            Close Code Graph{" "}
            <span className="font-normal text-muted-foreground">Ctrl+G</span>
          </RevealLabel>
          <X aria-hidden="true" className="relative" />
        </Button>
      </div>
      <div className="min-h-0 flex-1">
        <CodeGraphView onSelectionChange={setItems} selected={items} />
      </div>
      {composer({
        source: "Code Graph (projects, APIs, packages, and files)",
        items,
        images: [],
        hint: "Select a node, or Shift+drag to select several, then ask about them.",
      })}
    </div>
  );
}
