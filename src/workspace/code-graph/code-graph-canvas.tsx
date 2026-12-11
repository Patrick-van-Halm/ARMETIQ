import {
  Background,
  Controls,
  type Edge,
  Handle,
  MarkerType,
  type Node,
  type NodeChangeset,
  type NodeProps,
  type OnMove,
  type OnSelectionChangeFunc,
  Position,
  ReactFlow,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  ChevronRight,
  ExternalLink,
  FileCode,
  Folder,
  Network,
  Package,
} from "lucide-react";
import { useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { ExtendingText } from "@/components/ui/extending-text";
import { openWebLink } from "../../browser/web-links";
import type { buildCodeGraph } from "./code-graph-model";
import type { GraphContextItem } from "./graph-context";

type Graph = Pick<ReturnType<typeof buildCodeGraph>, "nodes" | "edges">;
type GraphNode = Graph["nodes"][number];
type FlowNode = Node<{ node: GraphNode }, "code">;

const fitOptions = {
  padding: { top: "24px", right: "24px", bottom: "24px", left: "56px" },
  maxZoom: 0.82,
  minZoom: 0.025,
} as const;
const hiddenHandle = { opacity: 0, pointerEvents: "none" } as const;
const handles = (["source", "target"] as const).flatMap((type) =>
  ([Position.Left, Position.Right] as const).map((position) => (
    <Handle
      key={`${type}:${position}`}
      id={position}
      type={type}
      position={position}
      isConnectable={false}
      style={hiddenHandle}
    />
  )),
);

function FileNode({ data: { node }, selected }: NodeProps<FlowNode>) {
  if (node.kind === "boundary") {
    return (
      <div
        className="size-1 rounded-full bg-muted-foreground"
        aria-hidden="true"
      >
        {handles}
      </div>
    );
  }
  const isFolder = node.kind === "folder";
  const canOpen = isFolder || node.kind === "repository";
  const Icon =
    node.kind === "package"
      ? Package
      : node.kind === "api"
        ? Network
        : canOpen
          ? Folder
          : FileCode;
  return (
    <div
      data-code-folder={canOpen ? node.id : undefined}
      className={`w-40 rounded-lg border bg-card px-3 py-2 ${selected ? "border-primary ring-2 ring-primary/30" : node.kind === "repository" ? "border-primary/45" : "border-border"}`}
    >
      {handles}
      <div className="flex items-center gap-2">
        <Icon
          aria-hidden="true"
          className="size-3.5 shrink-0 text-muted-foreground"
        />
        <p className="min-w-0 flex-1 text-sm font-medium">
          <ExtendingText>{node.label}</ExtendingText>
        </p>
        {node.packageUrl && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="nodrag nopan"
            aria-label={`Open ${node.label} package page`}
            aria-description={node.subtitle}
            title="Open package page in Browser"
            onClick={(event) => {
              event.stopPropagation();
              if (node.packageUrl) openWebLink(node.packageUrl);
            }}
          >
            <ExternalLink aria-hidden="true" />
          </Button>
        )}
        {canOpen && (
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
      {node.subtitle && (
        <p
          className={`mt-1 truncate text-xs text-muted-foreground ${node.kind === "package" ? "font-mono" : ""}`}
          title={node.subtitle}
        >
          {node.subtitle}
        </p>
      )}
    </div>
  );
}

const nodeTypes = { code: FileNode };

export function CodeGraphCanvas({
  graph,
  onOpenFolder,
  onSelectionChange,
  onMoveEnd,
}: {
  graph: Graph;
  onOpenFolder?: (id: string) => void;
  onSelectionChange: (items: GraphContextItem[]) => void;
  onMoveEnd: OnMove;
}) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const nodes: FlowNode[] = graph.nodes.map((node) => ({
    selected: selected.has(node.id),
    selectable: node.kind !== "boundary",
    focusable: node.kind !== "boundary",
    className: "nopan",
    id: node.id,
    type: "code",
    data: { node },
    position: { x: node.column * 216, y: node.row * 84 },
    ariaLabel:
      node.kind === "folder"
        ? `${node.label}, folder, ${node.fileCount} files. Enter to open.`
        : `${node.label}, ${node.kind}${node.subtitle ? `, ${node.subtitle}` : ""}${node.kind === "repository" ? ". Enter to zoom in." : ""}`,
  }));
  const columns = new Map(graph.nodes.map(({ id, column }) => [id, column]));
  const edges: Edge[] = graph.edges.map((edge) => {
    const source = columns.get(edge.source) ?? 0;
    const target = columns.get(edge.target) ?? 0;
    return {
      id: edge.id,
      source: edge.source,
      target: edge.target,
      sourceHandle: target < source ? Position.Left : Position.Right,
      targetHandle: target > source ? Position.Left : Position.Right,
      label: edge.label,
      ariaLabel: edge.description,
      selectable: false,
      markerEnd: {
        type: MarkerType.ArrowClosed,
        color: "var(--muted-foreground)",
      },
      style: { stroke: "var(--muted-foreground)", strokeWidth: 1.5 },
      labelStyle: { fill: "var(--foreground)", fontSize: 11 },
      labelBgStyle: { fill: "var(--card)" },
      labelBgPadding: [4, 2],
    };
  });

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

  function selectNodes(changes: NodeChangeset<FlowNode>) {
    const selection = changes.getByType("select");
    if (!selection.length) return;
    setSelected((previous) => {
      const next = new Set(previous);
      for (const change of selection) {
        if (change.selected) next.add(change.id);
        else next.delete(change.id);
      }
      return next;
    });
  }

  return (
    <ReactFlow
      nodes={nodes}
      edges={edges}
      onNodesChange={selectNodes}
      nodeTypes={nodeTypes}
      fitView
      fitViewOptions={fitOptions}
      minZoom={0.025}
      maxZoom={3}
      nodesDraggable={false}
      zoomOnDoubleClick={false}
      onlyRenderVisibleElements
      onMoveEnd={onMoveEnd}
      proOptions={{ hideAttribution: true }}
      nodesConnectable={false}
      nodesFocusable
      edgesFocusable={false}
      deleteKeyCode={null}
      selectionKeyCode="Shift"
      multiSelectionKeyCode={["Control", "Meta"]}
      onSelectionChange={handleSelection}
      onNodeDoubleClick={(_, { data: { node } }) => {
        if (node.kind === "folder" || node.kind === "repository")
          onOpenFolder?.(node.id);
      }}
    >
      <Background gap={20} size={1} />
      <Controls showInteractive={false} showFitView={false} />
    </ReactFlow>
  );
}
