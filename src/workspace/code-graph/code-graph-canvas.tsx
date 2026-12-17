import {
  Background,
  type Edge,
  Handle,
  MarkerType,
  type Node,
  type NodeChangeset,
  type NodeProps,
  type OnMove,
  Position,
  ReactFlow,
  type Viewport,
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
import { type PointerEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { ExtendingText } from "@/components/ui/extending-text";
import { HoverCard } from "@/components/ui/hover-card";
import { openWebLink } from "../../browser/web-links";
import { BoundaryChip } from "./boundary-chip";
import {
  CARD_WIDTH,
  COLUMN_WIDTH,
  cardLines,
  ROW_HEIGHT,
  traceGraph,
  type VisibleGraph,
} from "./graph-paths";
import { OVERVIEW_MAX_FIT, OVERVIEW_MIN_FIT } from "./use-workspace-viewport";

type MentionDrag = (event: PointerEvent, token: string, label: string) => void;
type GraphNode = VisibleGraph["nodes"][number];
type FlowNode = Node<
  {
    node: GraphNode;
    onOpen?: ((id: string) => void) | undefined;
    onFocusItem: (id: string) => void;
    /** The `@path` mention this card inserts into the prompt. */
    mention?: string | undefined;
    onMentionDrag: MentionDrag;
  },
  "code"
>;

const fitOptions = {
  padding: { top: "24px", right: "24px", bottom: "24px", left: "56px" },
  maxZoom: OVERVIEW_MAX_FIT,
  minZoom: OVERVIEW_MIN_FIT,
} as const;
// Keep workspace and boundary links visible even with many local connections.
const DENSE_EDGES = 40;
const hiddenHandle = { opacity: 0, pointerEvents: "none" } as const;
const handles = (["source", "target"] as const).flatMap((type) =>
  ([Position.Left, Position.Right, Position.Top, Position.Bottom] as const).map(
    (position) => (
      <Handle
        key={`${type}:${position}`}
        id={position}
        type={type}
        position={position}
        isConnectable={false}
        style={hiddenHandle}
      />
    ),
  ),
);

function FileNode({
  data: { node, onFocusItem, onOpen, mention, onMentionDrag },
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
  const isProject = node.kind === "repository";
  const openLabel = isProject
    ? "Open project"
    : isFolder
      ? "Open folder"
      : "Open file";
  const Icon =
    node.kind === "package"
      ? Package
      : node.kind === "api"
        ? Network
        : isFolder || isProject
          ? Folder
          : FileCode;
  return (
    <HoverCard
      content={
        mention ? "Drag into the prompt or press M to mention" : undefined
      }
    >
      <div
        data-code-open={onOpen ? node.id : undefined}
        data-code-mention={mention}
        onPointerDown={
          mention
            ? (event) => onMentionDrag(event, mention, node.label)
            : undefined
        }
        style={{ width: CARD_WIDTH }}
        className={`rounded-lg border bg-card px-3 py-2 ${mention ? "cursor-grab active:cursor-grabbing " : ""}${selected ? "border-primary ring-2 ring-primary/30" : node.kind === "repository" ? "border-primary/45" : "border-border"}`}
      >
        {handles}
        <div className="flex items-center gap-2">
          <Icon
            aria-hidden="true"
            className={`size-3.5 shrink-0 ${isProject || node.kind === "api" ? "text-primary" : "text-muted-foreground"}`}
          />
          <p className="min-w-0 flex-1 text-sm font-medium">
            <ExtendingText>{node.label}</ExtendingText>
          </p>
          {onOpen && (
            <HoverCard content={openLabel} side="top">
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="nodrag nopan"
                aria-label={`${openLabel}: ${node.label}`}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  onOpen(node.id);
                }}
              >
                <ChevronRight aria-hidden="true" />
              </Button>
            </HoverCard>
          )}
        </div>
        {isFolder && (
          <p className="mt-1 text-xs text-muted-foreground">
            {node.fileCount} {node.fileCount === 1 ? "file" : "files"}
          </p>
        )}
        {node.subtitle && (
          <div className="mt-1 flex items-center justify-between gap-1">
            <p
              className={`min-w-0 text-xs text-muted-foreground ${node.kind === "package" ? "font-mono" : ""}`}
            >
              <ExtendingText>{node.subtitle}</ExtendingText>
            </p>
            {node.packageUrl && (
              <HoverCard content="Open package page in Browser" side="top">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="nodrag nopan"
                  aria-label={`Open ${node.label} package page`}
                  aria-description={node.subtitle}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (node.packageUrl) openWebLink(node.packageUrl);
                  }}
                >
                  <ExternalLink aria-hidden="true" />
                </Button>
              </HoverCard>
            )}
          </div>
        )}
      </div>
    </HoverCard>
  );
}

const nodeTypes = { code: FileNode };

export function CodeGraphCanvas({
  graph,
  onOpenNode,
  focusedProject,
  selectedIds,
  onSelect,
  onMoveEnd,
  onFocusItem,
  initialViewport,
  mentionFor,
  onMentionDrag,
}: {
  graph: VisibleGraph;
  mentionFor: (node: GraphNode) => string | undefined;
  onMentionDrag: MentionDrag;
  onOpenNode: (id: string) => void;
  focusedProject: string;
  onFocusItem: (id: string) => void;
  selectedIds: string[];
  onSelect: (ids: string[]) => void;
  onMoveEnd: OnMove;
  initialViewport: Viewport | null;
}) {
  const selected = new Set(selectedIds);
  const [hovered, setHovered] = useState<string | null>(null);
  // Nodes are rebuilt each render; pass back measured sizes so edges keep their anchors.
  const [measured, setMeasured] = useState<
    ReadonlyMap<string, { width: number; height: number }>
  >(() => new Map());
  const graphNodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const links = graph.edges.filter(({ kind }) => kind !== "contains");
  const dense = links.length > (focusedProject ? DENSE_EDGES : 16);
  const active = new Set([...selected].filter((id) => graphNodes.has(id)));
  if (hovered && graphNodes.has(hovered)) active.add(hovered);
  const trace = traceGraph(graph.edges, active);
  const isContextLink = (edge: VisibleGraph["edges"][number]) => {
    const { source, target } = edge;
    const from = graphNodes.get(source)?.kind;
    const to = graphNodes.get(target)?.kind;
    return (
      edge.kind === "contains" ||
      (from === "repository" && to === "repository") ||
      from === "boundary" ||
      to === "boundary"
    );
  };
  const shownEdges = dense
    ? graph.edges.filter(
        (edge) => trace.links.has(edge.id) || isContextLink(edge),
      )
    : graph.edges;
  const tracing = trace.links.size > 0;
  const nodes: FlowNode[] = graph.nodes.map((node) => {
    const size = measured.get(node.id);
    const mention = mentionFor(node);
    const onOpen =
      node.kind === "folder" ||
      node.kind === "file" ||
      (node.kind === "repository" && node.id !== focusedProject)
        ? onOpenNode
        : undefined;
    return {
      selected: selected.has(node.id),
      selectable: node.kind !== "boundary",
      focusable: node.kind !== "boundary",
      className: "nopan transition-opacity",
      ...(tracing &&
        !trace.nodes.has(node.id) &&
        node.kind !== "boundary" && { style: { opacity: 0.35 } }),
      ...(size && { measured: size }),
      id: node.id,
      type: "code",
      data: { node, onFocusItem, onOpen, mention, onMentionDrag },
      position: { x: node.column * COLUMN_WIDTH, y: node.row * ROW_HEIGHT },
      ariaLabel:
        node.kind === "folder"
          ? `${node.label}, folder, ${node.fileCount} files. Enter to open.${mention ? " M to mention." : ""}`
          : `${node.label}, ${node.kind === "repository" ? "project" : node.kind}${node.subtitle ? `, ${node.subtitle}` : ""}${onOpen ? ". Enter to open." : ""}${mention ? ". M to mention." : ""}`,
    };
  });
  const edges: Edge[] = cardLines(shownEdges).map((edge) => {
    if (edge.kind === "contains") {
      const from = graphNodes.get(edge.source);
      const to = graphNodes.get(edge.target);
      const fromBottom =
        (from?.row ?? 0) * ROW_HEIGHT +
        (measured.get(edge.source)?.height ?? 56);
      const gap = Math.max(1, (to?.row ?? 0) * ROW_HEIGHT - fromBottom);
      return {
        id: edge.id,
        source: edge.source,
        target: edge.target,
        sourceHandle: Position.Bottom,
        targetHandle: Position.Top,
        type: "smoothstep",
        // Branch just below the parent, so the lines read as one tree.
        pathOptions: { stepPosition: Math.min(1, 14 / gap), borderRadius: 6 },
        ariaLabel: edge.description,
        selectable: false,
        style: {
          stroke: "var(--muted-foreground)",
          strokeDasharray: "3 4",
          strokeWidth: 1,
          opacity: tracing ? 0.12 : 0.35,
        },
      };
    }
    const source = graphNodes.get(edge.source)?.column ?? 0;
    const target = graphNodes.get(edge.target)?.column ?? 0;
    const highlighted = trace.links.has(edge.id);
    const context = isContextLink(edge);
    const stroke = highlighted ? "var(--primary)" : "var(--muted-foreground)";
    return {
      id: edge.id,
      source: edge.source,
      target: edge.target,
      sourceHandle: target < source ? Position.Left : Position.Right,
      targetHandle: target > source ? Position.Left : Position.Right,
      label: highlighted || (!tracing && context) ? edge.label : undefined,
      ariaLabel: edge.description,
      selectable: false,
      markerEnd: {
        type: MarkerType.ArrowClosed,
        color: stroke,
      },
      style: {
        stroke,
        strokeWidth: highlighted ? 2 : 1.5,
        opacity: highlighted || context ? 1 : tracing ? 0.18 : 0.65,
      },
      labelStyle: { fill: "var(--foreground)", fontSize: 11 },
      labelBgStyle: { fill: "var(--card)" },
      labelBgPadding: [4, 2],
    };
  });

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
    const next = new Set(selectedIds.filter((id) => graphNodes.has(id)));
    for (const change of selection) {
      if (change.selected) next.add(change.id);
      else next.delete(change.id);
    }
    onSelect([...next]);
  }

  return (
    <ReactFlow
      nodes={nodes}
      edges={edges}
      onNodesChange={selectNodes}
      nodeTypes={nodeTypes}
      fitView={!initialViewport}
      fitViewOptions={fitOptions}
      {...(initialViewport && { defaultViewport: initialViewport })}
      minZoom={0.025}
      maxZoom={3}
      nodesDraggable={false}
      zoomOnDoubleClick={false}
      onlyRenderVisibleElements
      onMoveEnd={(event, viewport) => {
        setHovered(null);
        onMoveEnd(event, viewport);
      }}
      proOptions={{ hideAttribution: true }}
      nodesConnectable={false}
      nodesFocusable
      edgesFocusable={false}
      deleteKeyCode={null}
      selectionKeyCode="Shift"
      multiSelectionKeyCode={["Control", "Meta"]}
      onNodeMouseEnter={(_, { id }) => setHovered(id)}
      onNodeMouseLeave={() => setHovered(null)}
      onNodeDoubleClick={(_, { data: { node, onOpen } }) => onOpen?.(node.id)}
    >
      <Background gap={20} size={1} />
    </ReactFlow>
  );
}
