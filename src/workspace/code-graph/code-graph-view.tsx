import { ChevronRight, RefreshCw, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/inline-error";
import { Input } from "@/components/ui/input";
import { CodeGraphCanvas } from "./code-graph-canvas";
import { buildCodeGraph } from "./code-graph-model";
import type { GraphContextItem } from "./graph-context";
import { useCodeGraph } from "./use-code-graph";

export function CodeGraphView({
  onSelectionChange,
}: {
  onSelectionChange: (items: GraphContextItem[]) => void;
}) {
  const { scans, error, scanning, refresh } = useCodeGraph();
  const [focus, setFocus] = useState("");
  const [query, setQuery] = useState("");
  const graph = useMemo(() => buildCodeGraph(scans, focus), [scans, focus]);
  const filter = query.trim().toLowerCase();
  const visible = useMemo(() => {
    if (!filter) return graph;
    const nodes = graph.nodes.filter(
      ({ id, label }) =>
        id
          .slice(id.indexOf(":") + 1)
          .toLowerCase()
          .includes(filter) || label.toLowerCase().includes(filter),
    );
    const ids = new Set(nodes.map(({ id }) => id));
    return {
      nodes,
      edges: graph.edges.filter(
        ({ source, target }) => ids.has(source) && ids.has(target),
      ),
    };
  }, [graph, filter]);
  const repoErrors = scans.flatMap(({ error, label }) =>
    error ? [`${label}: ${error}`] : [],
  );
  const scanError = error ?? (repoErrors.length ? repoErrors.join("\n") : null);
  const truncated = scans.some((scan) => scan.truncated);

  function openFolder(path: string) {
    setFocus(path);
    setQuery("");
    onSelectionChange([]);
  }

  function refreshGraph() {
    onSelectionChange([]);
    refresh();
  }

  return (
    <section
      aria-label="Code graph"
      className="flex h-full w-full min-h-0 min-w-0 flex-col"
      onKeyDownCapture={(event) => {
        if (
          event.key !== "Enter" ||
          event.ctrlKey ||
          event.metaKey ||
          !(event.target instanceof HTMLElement)
        )
          return;
        // React Flow focuses the node wrapper; the custom content identifies folders.
        const folder =
          event.target.querySelector<HTMLElement>("[data-code-folder]")?.dataset
            .codeFolder;
        if (folder) {
          event.preventDefault();
          event.stopPropagation();
          openFolder(folder);
        }
      }}
    >
      <div className="shrink-0 space-y-2 border-border border-b px-3 py-2">
        <nav
          aria-label="Code folders"
          className="flex min-w-0 items-center gap-1 overflow-x-auto"
        >
          {graph.breadcrumbs.map(({ id, label }, index) => {
            const active = index === graph.breadcrumbs.length - 1;
            return (
              <div key={id} className="flex shrink-0 items-center gap-1">
                {index > 0 && (
                  <ChevronRight
                    className="size-3 text-muted-foreground"
                    aria-hidden="true"
                  />
                )}
                {active ? (
                  <span
                    aria-current="location"
                    className="px-2 py-1 text-xs font-medium"
                  >
                    {label}
                  </span>
                ) : (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-xs"
                    onClick={() => openFolder(id)}
                  >
                    {label}
                  </Button>
                )}
              </div>
            );
          })}
        </nav>
        <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              type="search"
              aria-label="Filter folders and files"
              placeholder="Filter folders and files…"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                if (event.target.value.trim().toLowerCase() !== filter)
                  onSelectionChange([]);
              }}
              className="h-8 pl-8 text-xs"
            />
          </div>
          <Button
            variant="ghost"
            size="icon"
            className="size-8 shrink-0"
            aria-label="Refresh code graph"
            title="Refresh code graph"
            disabled={scanning}
            onClick={refreshGraph}
          >
            <RefreshCw aria-hidden="true" className="size-3.5" />
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Shift+drag to select several. Double-click a folder or press Enter to
          open it.
        </p>
        {truncated && (
          <p role="status" className="text-xs text-muted-foreground">
            This workspace is large; some files or imports weren’t scanned.
          </p>
        )}
      </div>
      {!scanning && scanError && (
        <InlineError
          compact
          className="m-3 w-auto shrink-0"
          message={
            graph.nodes.length
              ? "Some repositories couldn’t be fully scanned."
              : "Couldn’t scan the workspace."
          }
          detail={scanError}
          action={{ label: "Retry", onClick: refreshGraph }}
        />
      )}
      <div className="relative min-h-0 flex-1" aria-busy={scanning}>
        {scanning ? (
          <p role="status" className="p-3 text-sm text-muted-foreground">
            Scanning workspace files…
          </p>
        ) : visible.nodes.length ? (
          <CodeGraphCanvas
            key={JSON.stringify([focus, filter])}
            graph={visible}
            onOpenFolder={openFolder}
            onSelectionChange={onSelectionChange}
          />
        ) : (
          (!scanError || graph.nodes.length > 0) && (
            <p role="status" className="p-3 text-sm text-muted-foreground">
              {filter
                ? "No folders or files match your filter."
                : "No files to show here."}
            </p>
          )
        )}
      </div>
    </section>
  );
}
