import { ReactFlowProvider } from "@xyflow/react";
import { type KeyboardEvent, useMemo, useState } from "react";
import { InlineError } from "@/components/ui/inline-error";
import { ContractDetail } from "../api-map/api-map-detail";
import type { Contract } from "../api-map/api-map-model";
import { LiveStatus } from "../api-map/api-map-status";
import { useApiMap } from "../api-map/use-api-map";
import { CodeGraphCanvas } from "./code-graph-canvas";
import type { CodeEdge, CodeNode } from "./code-graph-model";
import type { GraphContextItem } from "./graph-context";
import { buildProjectFocusGraph } from "./project-focus-graph";
import { useCodeGraph } from "./use-code-graph";
import { useWorkspaceViewport } from "./use-workspace-viewport";
import { buildWorkspaceGraph } from "./workspace-graph-model";
import { WorkspaceGraphToolbar } from "./workspace-graph-toolbar";

type Props = {
  onSelectionChange: (items: GraphContextItem[]) => void;
  selected: GraphContextItem[];
};
type Graph = { nodes: CodeNode[]; edges: CodeEdge[] };

function openOnEnter(
  event: KeyboardEvent<HTMLElement>,
  open: (id: string) => void,
) {
  if (
    event.key !== "Enter" ||
    event.ctrlKey ||
    event.metaKey ||
    !(event.target instanceof HTMLElement)
  )
    return;
  const id =
    event.target.querySelector<HTMLElement>("[data-code-folder]")?.dataset
      .codeFolder;
  if (!id) return;
  event.preventDefault();
  event.stopPropagation();
  open(id);
}

function filterGraph(graph: Graph, filter: string) {
  if (!filter) return graph;
  const matches = new Set(
    graph.nodes
      .filter(({ label, subtitle, id }) =>
        [label, subtitle, id].some((value) =>
          value?.toLowerCase().includes(filter),
        ),
      )
      .map(({ id }) => id),
  );
  const projectIds = new Set(
    graph.nodes.filter(({ kind }) => kind === "repository").map(({ id }) => id),
  );
  const visible = new Set(matches);
  for (const { source, target } of graph.edges) {
    if (matches.has(source) && projectIds.has(target)) visible.add(target);
    if (matches.has(target) && projectIds.has(source)) visible.add(source);
  }
  return {
    nodes: graph.nodes.filter(({ id }) => visible.has(id)),
    edges: graph.edges.filter(
      ({ source, target }) => visible.has(source) && visible.has(target),
    ),
  };
}

function SelectedApiDetails({
  contract,
  incomplete,
}: {
  contract: Contract;
  incomplete: boolean;
}) {
  return (
    <details className="shrink-0 border-border border-t text-sm">
      <summary className="cursor-pointer px-3 py-2 focus-visible:outline-ring">
        API details
      </summary>
      <div className="max-h-44 overflow-auto">
        <ContractDetail
          contract={contract}
          scope="this workspace"
          incomplete={incomplete}
        />
      </div>
    </details>
  );
}

function WorkspaceView({ onSelectionChange, selected }: Props) {
  const { scans, error, scanning, refresh } = useCodeGraph();
  const api = useApiMap();
  const [query, setQuery] = useState("");
  const [focusRequest, setFocusRequest] = useState<{ id: string }>();
  const overview = useMemo(
    () => buildWorkspaceGraph(scans, api.contracts),
    [scans, api.contracts],
  );
  const projects = useMemo(
    () => overview.nodes.filter(({ kind }) => kind === "repository"),
    [overview],
  );
  const camera = useWorkspaceViewport(projects, overview.nodes, () => {
    setQuery("");
    onSelectionChange([]);
  });
  const { focus, bounds } = camera;
  const detail = useMemo(
    () =>
      focus
        ? buildProjectFocusGraph(overview, scans, focus, bounds)
        : undefined,
    [overview, scans, focus, bounds],
  );
  const filter = query.trim().toLowerCase();
  const graph = useMemo(
    () => filterGraph(detail ?? overview, filter),
    [detail, overview, filter],
  );
  const waitingForApis = !api.repos && !api.error;
  const loading = scanning || waitingForApis;
  const ready = !waitingForApis && (scans.length > 0 || !scanning);
  const errors = [
    error,
    api.error,
    ...scans.map(({ error }) => error),
    ...(api.repos ?? []).map(({ error }) => error),
  ].filter(Boolean);
  const truncated =
    scans.some((repo) => repo.truncated) ||
    api.repos?.some((repo) => repo.truncated);

  const contract =
    selected.length === 1
      ? api.contracts.find(({ id }) => `api:${id}` === selected[0]?.id)
      : undefined;

  function refreshGraph() {
    onSelectionChange([]);
    refresh();
    api.refresh();
  }

  function openNode(id: string) {
    const node = graph.nodes.find((node) => node.id === id);
    if (!node) return;
    if (node.kind === "repository") {
      if (camera.focus === id) return;
      camera.showProject(node);
    } else if (node.kind === "folder") {
      camera.openFolder(id);
    }
  }

  function focusItem(id: string) {
    const node = overview.nodes.find((node) => node.id === id);
    if (!node) return;
    if (node.kind !== "repository") setFocusRequest({ id });
    camera.focusItem(node);
  }

  return (
    <section
      aria-label="Code graph"
      className="flex h-full w-full min-h-0 min-w-0 flex-col"
      onKeyDownCapture={(event) => openOnEnter(event, openNode)}
    >
      <WorkspaceGraphToolbar
        focus={camera.focus}
        breadcrumbs={detail?.breadcrumbs ?? []}
        query={query}
        scanning={loading}
        truncated={Boolean(truncated)}
        status={
          <LiveStatus
            scanning={api.scanning}
            updatedAt={api.updatedAt}
            freshness={api.freshness}
          />
        }
        onOverview={() => {
          setQuery("");
          camera.showOverview();
        }}
        onOpenFolder={camera.openFolder}
        onQueryChange={(next) => {
          setQuery(next);
          onSelectionChange([]);
        }}
        onRefresh={refreshGraph}
      />
      {!loading && errors.length > 0 && (
        <InlineError
          compact
          className="m-3 w-auto shrink-0"
          message={
            overview.nodes.length
              ? "Some graph data could not be scanned."
              : "Could not scan the workspace."
          }
          detail={errors.join("\n")}
          action={{
            label: "Retry",
            onClick: () => {
              refresh();
              api.refresh();
            },
          }}
        />
      )}
      <div
        ref={camera.frame}
        className={`relative min-h-0 flex-1 transition-opacity duration-150 ease-out motion-reduce:transition-none ${camera.faded ? "opacity-0" : "opacity-100"}`}
        aria-busy={loading || camera.faded}
      >
        {ready && (
          <CodeGraphCanvas
            graph={graph}
            onOpenFolder={openNode}
            onSelectionChange={onSelectionChange}
            onMoveEnd={camera.onMoveEnd}
            onFocusItem={focusItem}
            focusRequest={focusRequest}
          />
        )}
        {loading && !ready && (
          <p className="p-3 text-sm text-muted-foreground" role="status">
            Scanning workspace files and APIs…
          </p>
        )}
        {!loading &&
          !graph.nodes.length &&
          (query.trim() || !errors.length) && (
            <p
              className="pointer-events-none absolute top-0 left-0 p-3 text-sm text-muted-foreground"
              role="status"
            >
              {query.trim()
                ? "Nothing matches your filter."
                : "No projects to show."}
            </p>
          )}
      </div>
      {contract && (
        <SelectedApiDetails
          key={contract.id}
          contract={contract}
          incomplete={Boolean(truncated || errors.length)}
        />
      )}
    </section>
  );
}

export function CodeGraphView(props: Props) {
  return (
    <ReactFlowProvider>
      <WorkspaceView {...props} />
    </ReactFlowProvider>
  );
}
