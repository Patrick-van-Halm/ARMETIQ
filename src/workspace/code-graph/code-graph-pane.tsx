import { X } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { DiscussContext } from "../../conversation/discuss-composer";
import { ApiMapView } from "../api-map/api-map-pane";
import { CodeGraphView } from "./code-graph-view";
import type { GraphContextItem } from "./graph-context";

type Tab = "code" | "api";

const tabs: { id: Tab; label: string; source: string; hint: string }[] = [
  {
    id: "code",
    label: "Code",
    source: "Code Graph (imports between folders and files)",
    hint: "Click a box, or Shift+drag to select several, then ask about them.",
  },
  {
    id: "api",
    label: "API",
    source: "Code Graph (API routes and calls)",
    hint: "Select a repository, connection or endpoint, then ask about it.",
  },
];

/** Full-width pane with the workspace's import graph and API map, plus a composer to discuss a selection. */
export function CodeGraphPane({
  stack,
  onClose,
  composer,
}: {
  stack: boolean;
  onClose: () => void;
  composer: (context: DiscussContext) => ReactNode;
}) {
  const [tab, setTab] = useState<Tab>("code");
  const [items, setItems] = useState<GraphContextItem[]>([]);
  const current = tabs.find(({ id }) => id === tab) ?? tabs[0];
  return (
    <Tabs
      value={tab}
      onValueChange={(next) => {
        setItems([]);
        setTab(next === "api" ? "api" : "code");
      }}
      aria-label="Code Graph"
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-0"
    >
      <div className="flex h-12 shrink-0 items-center gap-3 border-b border-border pr-2 pl-4">
        <h1 className="text-sm font-semibold">Code Graph</h1>
        <TabsList aria-label="Code Graph views">
          {tabs.map(({ id, label }) => (
            <TabsTrigger key={id} value={id} className="px-3">
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        <Button
          size="icon-sm"
          variant="ghost"
          className="ml-auto"
          aria-label="Close Code Graph"
          title="Close Code Graph (Ctrl+G)"
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </Button>
      </div>
      <TabsContent value="code" className="flex min-h-0 flex-col">
        <CodeGraphView onSelectionChange={setItems} />
      </TabsContent>
      <TabsContent value="api" className="flex min-h-0 flex-col">
        <ApiMapView stack={stack} onSelectionChange={setItems} />
      </TabsContent>
      {current &&
        composer({
          source: current.source,
          items,
          images: [],
          hint: current.hint,
        })}
    </Tabs>
  );
}
