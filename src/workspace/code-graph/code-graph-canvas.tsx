import {
  Background,
  Controls,
  type Edge,
  Handle,
  MarkerType,
  type Node,
  type NodeProps,
  type OnSelectionChangeFunc,
  Position,
  ReactFlow,
  useReactFlow,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { ChevronRight, FileCode, Folder } from "lucide-react";
import { useCallback, useEffect, useRef } from "react";
import type { buildCodeGraph } from "./code-graph-model";
import type { GraphContextItem } from "./graph-context";

type Graph = Pick<ReturnType<typeof buildCodeGraph>, "nodes" | "edges">;
type GraphNode = Graph["nodes"][number];
type FlowNode = Node<{ node: GraphNode }, "code">;

const fitOptions = {
  padding: { top: "24px", right: "24px", bottom: "24px", left: "56px" },
  maxZoom: 1,
  // Keep labels readable; a wide graph can be panned or zoomed out with the controls.
  minZoom: 0.6,
} as const;
const hiddenHandle = { opacity: 0, pointerEvents: "none" } as const;

function FileNode({ data: { node }, selected }: NodeProps<FlowNode>) {
  const isFolder = node.kind === "folder";
  const Icon = isFolder ? Folder : FileCode;
  return (
    <div
      data-code-folder={isFolder ? node.id : undefined}
      className={`w-40 rounded-lg border bg-card px-3 py-2 ${selected ? "border-primary ring-2 ring-primary/30" : "border-border"}`}
    >
      <Handle
        type="target"
        position={Position.Left}
        isConnectable={false}
        style={hiddenHandle}
      />
      <div className="flex items-center gap-2">
        <Icon
          aria-hidden="true"
          className="size-3.5 shrink-0 text-muted-foreground"
        />
        <p
          className="min-w-0 flex-1 truncate text-sm font-medium"
          title={node.label}
        >
          {node.label}
        </p>
        {isFolder && (
          <ChevronRight
            aria-hidden="true"
            className="size-3 shrink-0 text-muted-foreground"
          />
        )}
      </div>
      {isFolder && (
        <p className="mt-1 text-xs text-muted-foreground">
          {node.fileCount} {node.fileCount === 1 ? "file" : "files"}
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

const nodeTypes = { code: FileNode };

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

export function CodeGraphCanvas({
  graph,
  onOpenFolder,
  onSelectionChange,
}: {
  graph: Graph;
  onOpenFolder: (id: string) => void;
  onSelectionChange: (items: GraphContextItem[]) => void;
}) {
  const nodes: FlowNode[] = graph.nodes.map((node) => ({
    id: node.id,
    type: "code",
    data: { node },
    position: { x: node.column * 216, y: node.row * 84 },
    ariaLabel:
      node.kind === "folder"
        ? `${node.label}, folder, ${node.fileCount} files. Enter to open.`
        : `${node.label}, file`,
  }));
  const edges: Edge[] = graph.edges.map((edge) => ({
    id: edge.id,
    source: edge.source,
    target: edge.target,
    label: String(edge.count),
    ariaLabel: `${edge.count} imports`,
    selectable: false,
    markerEnd: {
      type: MarkerType.ArrowClosed,
      color: "var(--muted-foreground)",
    },
    style: { stroke: "var(--muted-foreground)", strokeWidth: 1.5 },
    labelStyle: { fill: "var(--foreground)", fontSize: 11 },
    labelBgStyle: { fill: "var(--card)" },
    labelBgPadding: [4, 2],
  }));

  const handleSelection = useCallback<OnSelectionChangeFunc<FlowNode>>(
    ({ nodes }) => {
      onSelectionChange(
        nodes.map(
          ({
            data: {
              node: { id, label, detail },
            },
          }) => ({ id, label, detail }),
        ),
      );
    },
    [onSelectionChange],
  );

  return (
    <ReactFlow
      defaultNodes={nodes}
      defaultEdges={edges}
      nodeTypes={nodeTypes}
      fitView
      fitViewOptions={fitOptions}
      minZoom={0.1}
      proOptions={{ hideAttribution: true }}
      nodesConnectable={false}
      nodesFocusable
      edgesFocusable={false}
      deleteKeyCode={null}
      selectionKeyCode="Shift"
      multiSelectionKeyCode={["Control", "Meta"]}
      onSelectionChange={handleSelection}
      onNodeDoubleClick={(_, { data: { node } }) => {
        if (node.kind === "folder") onOpenFolder(node.id);
      }}
    >
      <Background gap={20} size={1} />
      <Controls showInteractive={false} fitViewOptions={fitOptions} />
      <RefitOnResize />
    </ReactFlow>
  );
}
