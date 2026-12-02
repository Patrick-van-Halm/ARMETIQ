import { Button } from "@/components/ui/button";
import type { GraphSelection } from "./api-map-graph-canvas";
import { type Graph, isUnresolved } from "./api-map-graph-model";
import { EdgeList, EndpointList } from "./api-map-lists";
import type { Contract } from "./api-map-model";

export type DetailView = "connections" | "endpoints";

function Overview({
  graph,
  contracts,
  view,
  onView,
  onSelect,
  onOpen,
}: {
  graph: Graph;
  contracts: Contract[];
  view: DetailView;
  onView: (view: DetailView) => void;
  onSelect: (selection: GraphSelection) => void;
  onOpen: (id: string) => void;
}) {
  const where = graph.byRepo ? "repositories" : "top-level folders";
  const views = [
    ["connections", `Connections (${graph.edges.length})`],
    ["endpoints", `Endpoints (${contracts.length})`],
  ] as const;
  let body = null;
  if (view === "endpoints")
    body = contracts.length ? (
      <EndpointList contracts={contracts} onOpen={onOpen} />
    ) : (
      <p className="p-3 text-sm text-muted-foreground">
        No endpoints match this filter.
      </p>
    );
  else
    body = graph.edges.length ? (
      <EdgeList graph={graph} edges={graph.edges} onSelect={onSelect} />
    ) : (
      <p className="p-3 text-sm text-muted-foreground">
        No calls cross between {where}. Select a box or open Endpoints.
      </p>
    );
  return (
    <>
      <fieldset className="flex gap-1 px-2 pt-2 pb-1">
        <legend className="sr-only">Show</legend>
        {views.map(([id, label]) => (
          <Button
            key={id}
            size="sm"
            variant={view === id ? "secondary" : "ghost"}
            aria-pressed={view === id}
            onClick={() => onView(id)}
          >
            {label}
          </Button>
        ))}
      </fieldset>
      {body}
    </>
  );
}

/** What sits under the graph: the selected box or arrow, or an overview of all calls. */
export function GraphDetail({
  graph,
  contracts,
  selection,
  view,
  onView,
  onSelect,
  onOpen,
}: {
  graph: Graph;
  contracts: Contract[];
  selection: GraphSelection;
  view: DetailView;
  onView: (view: DetailView) => void;
  onSelect: (selection: GraphSelection) => void;
  onOpen: (id: string) => void;
}) {
  const name = (id: string) =>
    graph.nodes.find((node) => node.id === id)?.label ?? id;
  const edge =
    selection?.kind === "edge" &&
    graph.edges.find(({ id }) => id === selection.id);
  if (edge)
    return (
      <EndpointList
        title={`${name(edge.source)} → ${name(edge.target)}`}
        contracts={edge.contracts}
        onOpen={onOpen}
      />
    );
  const node =
    selection?.kind === "node" &&
    graph.nodes.find(({ id }) => id === selection.id);
  if (node) {
    const linked = graph.edges.filter(
      ({ source, target }) => source === node.id || target === node.id,
    );
    const called = isUnresolved(node.id)
      ? [...new Set(linked.flatMap((edge) => edge.contracts))]
      : [];
    return (
      <>
        <h3 className="px-3 pt-3 text-sm font-semibold">{node.label}</h3>
        <p className="px-3 text-xs text-muted-foreground">{node.detail}</p>
        <EdgeList graph={graph} edges={linked} onSelect={onSelect} />
        <EndpointList title="Called here" contracts={called} onOpen={onOpen} />
        <EndpointList
          title="Inside"
          contracts={node.internal}
          onOpen={onOpen}
        />
        <EndpointList
          title="Not called"
          contracts={node.unused}
          onOpen={onOpen}
        />
        {!linked.length && !node.internal.length && !node.unused.length && (
          <p className="p-3 text-sm text-muted-foreground">
            Nothing here matches this filter.
          </p>
        )}
      </>
    );
  }
  return (
    <Overview
      graph={graph}
      contracts={contracts}
      view={view}
      onView={onView}
      onSelect={onSelect}
      onOpen={onOpen}
    />
  );
}
