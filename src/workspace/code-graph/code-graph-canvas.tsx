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
  Panel,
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
import { BoundaryChip } from "./boundary-chip";
import type { buildCodeGraph } from "./code-graph-model";
import type { GraphContextItem } from "./graph-context";

type Graph = Pick<ReturnType<typeof buildCodeGraph>, "nodes" | "edges">;
type GraphNode = Graph["nodes"][number];
type FlowNode = Node<
  { node: GraphNode; onFocusItem: (id: string) => void },
  "code"
>;

const fitOptions = {
  padding: { top: "24px", right: "24px", bottom: "24px", left: "56px" },
  maxZoom: 0.82,
  minZoom: 0.025,
} as const;
// Above this, only project-to-project links stay visible until a card is hovered or selected.
const DENSE_EDGES = 40;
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

function FileNode({
  data: { node, onFocusItem },
  selected,
}: NodeProps<FlowNode>) {
  if (node.kind === "boundary") {
    return (
      <div>
        {handles}
        {node.boundary && (
          <BoundaryChip
            label={node.label}
            boundary={node.boundary}
            onFocusItem={onFocusItem}
          />
        )}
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
  onFocusItem,
  focusRequest,
}: {
  graph: Graph;
  onOpenFolder?: (id: string) => void;
  onFocusItem: (id: string) => void;
  /** A new object selects its id, even when the same item is requested again. */
  focusRequest?: { id: string } | undefined;
  onSelectionChange: (items: GraphContextItem[]) => void;
  onMoveEnd: OnMove;
}) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [hovered, setHovered] = useState<string | null>(null);
  const [handledRequest, setHandledRequest] = useState(focusRequest);
  if (focusRequest !== handledRequest) {
    setHandledRequest(focusRequest);
    if (focusRequest) setSelected(new Set([focusRequest.id]));
  }
  // Nodes are rebuilt each render; pass back measured sizes so edges keep their anchors.
  const [measured, setMeasured] = useState<
    ReadonlyMap<string, { width: number; height: number }>
  >(() => new Map());
  const kinds = new Map(graph.nodes.map(({ id, kind }) => [id, kind]));
  const dense = graph.edges.length > DENSE_EDGES;
  const active = new Set(selected);
  if (hovered) active.add(hovered);
  const touchesActive = ({ source, target }: Graph["edges"][number]) =>
    active.has(source) || active.has(target);
  const shownEdges = dense
    ? graph.edges.filter(
        (edge) =>
          touchesActive(edge) ||
          (kinds.get(edge.source) === "repository" &&
            kinds.get(edge.target) === "repository"),
      )
    : graph.edges;
  const related = new Set(active);
  for (const edge of shownEdges) {
    if (!touchesActive(edge)) continue;
    related.add(edge.source);
    related.add(edge.target);
  }
  const dimNodes = dense && active.size > 0;
  const nodes: FlowNode[] = graph.nodes.map((node) => {
    const size = measured.get(node.id);
    return {
      selected: selected.has(node.id),
      selectable: node.kind !== "boundary",
      focusable: node.kind !== "boundary",
      className: "nopan transition-opacity",
      ...(dimNodes && !related.has(node.id) && { style: { opacity: 0.3 } }),
      ...(size && { measured: size }),
      id: node.id,
      type: "code",
      data: { node, onFocusItem },
      position: { x: node.column * 216, y: node.row * 84 },
      ariaLabel:
        node.kind === "folder"
          ? `${node.label}, folder, ${node.fileCount} files. Enter to open.`
          : `${node.label}, ${node.kind}${node.subtitle ? `, ${node.subtitle}` : ""}${node.kind === "repository" ? ". Enter to zoom in." : ""}`,
    };
  });
  const columns = new Map(graph.nodes.map(({ id, column }) => [id, column]));
  const edges: Edge[] = shownEdges.map((edge) => {
    const source = columns.get(edge.source) ?? 0;
    const target = columns.get(edge.target) ?? 0;
    const stroke =
      dimNodes && touchesActive(edge)
        ? "var(--primary)"
        : "var(--muted-foreground)";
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
        color: stroke,
      },
      style: { stroke, strokeWidth: 1.5 },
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
    const sizes = changes.getByType("dimensions");
    if (sizes.length) {
      setMeasured((previous) => {
        const next = new Map(previous);
        for (const { id, dimensions } of sizes) {
          if (dimensions) next.set(id, dimensions);
        }
        return next;
      });
    }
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
      onNodeMouseEnter={(_, { id }) => setHovered(id)}
      onNodeMouseLeave={() => setHovered(null)}
      onNodeDoubleClick={(_, { data: { node } }) => {
        if (node.kind === "folder" || node.kind === "repository")
          onOpenFolder?.(node.id);
      }}
    >
      <Background gap={20} size={1} />
      <Controls showInteractive={false} showFitView={false} />
      {dense && !active.size && (
        <Panel
          position="bottom-right"
          className="pointer-events-none rounded-md bg-background/90 px-2 py-1 text-xs text-muted-foreground"
        >
          Hover or select a card to see its connections
        </Panel>
      )}
    </ReactFlow>
  );
}
