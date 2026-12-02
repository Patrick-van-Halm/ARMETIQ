import {
  Background,
  Controls,
  type Edge,
  Handle,
  MarkerType,
  type Node,
  type NodeProps,
  type OnEdgesChange,
  type OnNodesChange,
  Position,
  ReactFlow,
  useReactFlow,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useEffect, useRef, useState } from "react";
import {
  type Graph,
  type GraphNode,
  isUnresolved,
} from "./api-map-graph-model";
import type { ContractStatus } from "./api-map-model";

export type GraphSelection = { kind: "node" | "edge"; id: string } | null;

type RepoFlowNode = Node<{ node: GraphNode }, "repo">;

const stroke: Record<ContractStatus, string> = {
  linked: "var(--success)",
  "no-consumer": "var(--muted-foreground)",
  ambiguous: "var(--warning)",
  "no-provider": "var(--warning)",
};
const hiddenHandle = { opacity: 0, pointerEvents: "none" } as const;
// Extra left padding keeps boxes clear of the zoom controls.
const fitOptions = {
  padding: { top: "24px", right: "24px", bottom: "24px", left: "56px" },
  maxZoom: 1,
} as const;

function count(value: number, label: string) {
  return value ? `${value} ${label}` : null;
}

function RepoNode({ data: { node }, selected }: NodeProps<RepoFlowNode>) {
  const notes = [
    count(node.internal.length, "internal"),
    count(node.unused.length, "not called"),
  ].filter(Boolean);
  return (
    <div
      className={`w-40 rounded-lg border bg-card px-3 py-2 text-left ${isUnresolved(node.id) ? "border-dashed" : ""} ${selected ? "border-primary ring-2 ring-primary/30" : "border-border"}`}
    >
      <Handle
        type="target"
        position={Position.Left}
        isConnectable={false}
        style={hiddenHandle}
      />
      <p className="truncate text-sm font-medium" title={node.label}>
        {node.label}
      </p>
      <p className="truncate text-xs text-muted-foreground" title={node.detail}>
        {node.detail}
      </p>
      {notes.length > 0 && (
        <p className="mt-1 text-[0.7rem] text-muted-foreground">
          {notes.join(" · ")}
        </p>
      )}
      <Handle
        type="source"
        position={Position.Right}
        isConnectable={false}
        style={hiddenHandle}
      />
    </div>
  );
}

const nodeTypes = { repo: RepoNode };

/** Refits the graph when the pane is resized, such as when the window narrows. */
function RefitOnResize() {
  const { fitView } = useReactFlow();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    let first = true;
    const observer = new ResizeObserver(() => {
      if (first) first = false;
      else void fitView(fitOptions);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [fitView]);
  return (
    <div
      ref={ref}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0"
    />
  );
}

/** Draws repositories as boxes and calls between them as arrows; drag, pan and zoom are local only. */
export function GraphCanvas({
  graph,
  selection,
  onSelect,
}: {
  graph: Graph;
  selection: GraphSelection;
  onSelect: (selection: GraphSelection) => void;
}) {
  const [moved, setMoved] = useState<Record<string, { x: number; y: number }>>(
    {},
  );
  const nodes: RepoFlowNode[] = graph.nodes.map((node) => ({
    id: node.id,
    type: "repo",
    data: { node },
    position: moved[node.id] ?? { x: node.column * 200, y: node.row * 100 },
    selected: selection?.kind === "node" && selection.id === node.id,
    ariaLabel: `${node.label}, ${node.detail}`,
  }));
  const edges: Edge[] = graph.edges.map((edge) => {
    const color = stroke[edge.status];
    const from = graph.nodes.find(({ id }) => id === edge.source)?.label;
    const to = graph.nodes.find(({ id }) => id === edge.target)?.label;
    return {
      id: edge.id,
      source: edge.source,
      target: edge.target,
      label: String(edge.contracts.length),
      selected: selection?.kind === "edge" && selection.id === edge.id,
      ariaLabel: `${from} calls ${to}: ${edge.contracts.length} endpoints`,
      markerEnd: { type: MarkerType.ArrowClosed, color },
      style: { stroke: color, strokeWidth: 1.5 },
      labelStyle: { fill: "var(--foreground)", fontSize: 11 },
      labelBgStyle: { fill: "var(--card)" },
      labelBgPadding: [4, 2] as [number, number],
    };
  });

  const onNodesChange: OnNodesChange<RepoFlowNode> = (changes) => {
    for (const change of changes) {
      if (change.type === "position" && change.position) {
        const { id, position } = change;
        setMoved((previous) => ({ ...previous, [id]: position }));
      } else if (change.type === "select" && change.selected)
        onSelect({ kind: "node", id: change.id });
    }
  };
  const onEdgesChange: OnEdgesChange = (changes) => {
    for (const change of changes)
      if (change.type === "select" && change.selected)
        onSelect({ kind: "edge", id: change.id });
  };

  return (
    <ReactFlow
      key={graph.nodes.map(({ id }) => id).join("\n")}
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      fitView
      fitViewOptions={fitOptions}
      proOptions={{ hideAttribution: true }}
      minZoom={0.25}
      nodesConnectable={false}
      deleteKeyCode={null}
      onNodesChange={onNodesChange}
      onEdgesChange={onEdgesChange}
      onPaneClick={() => onSelect(null)}
    >
      <Background gap={20} size={1} />
      <Controls showInteractive={false} />
      <RefitOnResize />
    </ReactFlow>
  );
}
