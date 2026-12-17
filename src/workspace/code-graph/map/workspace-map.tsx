import forceAtlas2 from "graphology-layout-forceatlas2";
import { useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_CAMERA_STATE, Sigma } from "sigma";
import { extremityArrow, pathCurved, pathLine } from "sigma/rendering";
import type { EdgeDisplayData, NodeDisplayData } from "sigma/types";
import {
  type MapEdgeAttributes,
  type MapNodeAttributes,
  mapLegend,
  mapSummaries,
  type WorkspaceMapGraph,
} from "./workspace-map-model";

/** ForceAtlas2 passes for a fresh layout; graphs with saved positions only settle. */
const FULL_ITERATIONS = 400;
const SETTLE_ITERATIONS = 40;
/** Main-thread budget per frame: the app's CSP blocks the layout's blob worker. */
const FRAME_BUDGET_MS = 12;
const DIMMED = "#33415566";
const LABEL = "#e2e8f0";
const HOVER_LABEL = "#0f172a";

const reduceMotion = () =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

type NodeState = { isSelected: boolean };
type GraphState = { isFocused: boolean };
type MapRenderer = Sigma<
  MapNodeAttributes,
  MapEdgeAttributes,
  Record<string, unknown>,
  NodeState,
  Record<string, never>,
  GraphState
>;
type Focus = {
  hovered: string | null;
  matches: ReadonlySet<string>;
  nodes: ReadonlySet<string>;
  edges: Set<string>;
  selected: Set<string>;
};

/**
 * Sigma re-renders items whose state changes, and every item when the graph state
 * changes. A full refresh would also clear the hover and fire leaveNode, so the map
 * only ever updates state.
 */
function paint(sigma: MapRenderer, focus: Focus) {
  const graph = sigma.getGraph();
  const { hovered, matches } = focus;
  const nodes = hovered
    ? new Set([hovered, ...graph.neighbors(hovered)])
    : matches;
  const edges = new Set<string>();
  if (hovered) graph.forEachEdge(hovered, (edge) => edges.add(edge));
  else if (matches.size)
    graph.forEachEdge((edge, _, source, target) => {
      if (matches.has(source) && matches.has(target)) edges.add(edge);
    });
  sigma.setNodesState(
    [...focus.nodes].filter((node) => !nodes.has(node)),
    { isHighlighted: false },
  );
  sigma.setNodesState([...nodes], { isHighlighted: true });
  sigma.setEdgesState(
    [...focus.edges].filter((edge) => !edges.has(edge)),
    { isHighlighted: false },
  );
  sigma.setEdgesState([...edges], { isHighlighted: true });
  // Sigma tracks hasHovered itself; changing graph state rebuilds every item and drops the hover.
  const searching = !hovered && nodes.size > 0;
  if (sigma.getGraphState().isFocused !== searching)
    sigma.setGraphState({ isFocused: searching });
  focus.nodes = nodes;
  focus.edges = edges;
}

/** Positions survive rescans, so the map doesn't reshuffle every few seconds. */
function runLayout(
  graph: WorkspaceMapGraph,
  positions: Map<string, { x: number; y: number }>,
  onDone: () => void,
): () => void {
  let known = 0;
  graph.forEachNode((node) => {
    const saved = positions.get(node);
    if (!saved) return;
    known++;
    graph.mergeNodeAttributes(node, saved);
  });
  let remaining =
    known > graph.order * 0.9 ? SETTLE_ITERATIONS : FULL_ITERATIONS;
  const settings = {
    ...forceAtlas2.inferSettings(graph),
    barnesHutOptimize: graph.order > 400,
    gravity: 1,
    scalingRatio: 6,
  };
  let step = 2;
  let frame = 0;
  const tick = () => {
    const start = performance.now();
    const iterations = Math.min(step, remaining);
    forceAtlas2.assign(graph, {
      iterations,
      settings,
      getEdgeWeight: "weight",
    });
    remaining -= iterations;
    const elapsed = performance.now() - start;
    step = Math.max(
      1,
      Math.round(step * (elapsed > FRAME_BUDGET_MS ? 0.7 : 1.3)),
    );
    if (remaining > 0) {
      frame = requestAnimationFrame(tick);
      return;
    }
    graph.forEachNode((node, { x, y }) => {
      positions.set(node, { x, y });
    });
    onDone();
  };
  frame = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(frame);
}

export function WorkspaceMap({
  graph,
  selectedIds,
  matches,
  querying,
  fitRequest,
  onSelect,
  onOpen,
}: {
  graph: WorkspaceMapGraph;
  selectedIds: string[];
  matches: ReadonlySet<string>;
  querying: boolean;
  fitRequest: number;
  onSelect: (ids: string[]) => void;
  onOpen: (id: string) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<string, { x: number; y: number }>());
  const renderer = useRef<MapRenderer | null>(null);
  const focus = useRef<Focus>({
    hovered: null,
    matches: new Set(),
    nodes: new Set(),
    edges: new Set(),
    selected: new Set(),
  });
  const handlers = useRef({ onSelect, onOpen, selectedIds });
  const [arranging, setArranging] = useState(true);
  const [short, setShort] = useState(false);

  useEffect(() => {
    handlers.current = { onSelect, onOpen, selectedIds };
  }, [onSelect, onOpen, selectedIds]);

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    setArranging(graph.order > 1);
    // State belongs to the previous renderer; this one starts clean.
    Object.assign(focus.current, {
      hovered: null,
      matches: new Set(),
      nodes: new Set(),
      edges: new Set(),
      selected: new Set(),
    });
    const sigma: MapRenderer = new Sigma(graph, element, {
      customNodeState: { isSelected: false },
      customGraphState: { isFocused: false },
      primitives: {
        edges: {
          paths: [pathLine(), pathCurved()],
          extremities: [extremityArrow()],
        },
      },
      settings: {
        allowInvalidContainer: true,
        // Sigma re-picks after every frame; padding keeps a hover on small dots from flickering off.
        nodePickingPadding: 4,
        // Sizes are screen pixels and grow only slightly with zoom, so dense areas stay dots.
        itemSizesReference: "screen",
        autoRescaleContent: "positions",
        zoomToSizeRatioFunction: (ratio) => ratio ** 0.3,
        hideEdgesOnMove: graph.size > 20_000,
        labelRenderedSizeThreshold: 5.5,
        labelDensity: 0.72,
        labelGridCellSize: 85,
        stagePadding: 48,
        renderEdgeLabels: true,
        minCameraRatio: 0.02,
        maxCameraRatio: 4,
      },
      nodeReducer: (
        id,
        data,
        attributes,
        state,
        graphState,
      ): Partial<NodeDisplayData> => {
        const priority =
          attributes.kind === "folder" || attributes.kind === "repository";
        const peer =
          id === mapSummaries.package
            ? graph.inNeighbors(id)[0]
            : attributes.kind === "repository" &&
                graph.hasEdge(id, mapSummaries.package)
              ? mapSummaries.package
              : undefined;
        const shown = graphState.isFocused || graphState.hasHovered;
        const picked = state.isSelected;
        if (shown && !state.isHighlighted && !state.isHovered && !picked)
          return {
            ...data,
            color: DIMMED,
            labelVisibility: "hidden",
            zIndex: 0,
          };
        return {
          ...data,
          label:
            state.isHovered || graphState.isFocused || picked
              ? attributes.label
              : attributes.compactLabel,
          labelPosition: (
            peer
              ? attributes.y > graph.getNodeAttribute(peer, "y")
              : attributes.kind === "file"
          )
            ? "above"
            : "below",
          labelColor:
            state.isHovered || picked
              ? HOVER_LABEL
              : attributes.region
                ? attributes.color
                : LABEL,
          ...(!state.isHovered &&
            !picked && {
              labelBackgroundColor: "rgba(11, 13, 20, 0.9)",
              labelBackgroundPadding: 2,
            }),
          ...(attributes.region &&
            !state.isHovered &&
            !picked && {
              backdropVisibility: "visible",
              backdropArea: "node",
              backdropColor: attributes.region.fill,
              backdropBorderColor: attributes.region.outline,
              backdropBorderWidth: 1,
              backdropPadding: data.size * 2.1,
              backdropShadowBlur: 0,
            }),
          labelVisibility:
            state.isHovered ||
            picked ||
            id === mapSummaries.package ||
            (shown && (graphState.isFocused || priority))
              ? "visible"
              : data.labelVisibility,
          labelSize: priority ? 13 : 11,
          size: picked ? data.size + 3 : data.size,
          zIndex: picked || shown ? 2 : 1,
          ...(picked && {
            backdropVisibility: "visible",
            backdropColor: attributes.color,
          }),
        };
      },
      edgeReducer: (
        _,
        data,
        attributes,
        state,
        graphState,
      ): Partial<EdgeDisplayData> => {
        const hovered = focus.current.hovered;
        const showLabel =
          state.isHighlighted && hovered && graph.degree(hovered) <= 12;
        const style: Partial<EdgeDisplayData> = {
          ...data,
          labelVisibility: showLabel ? "visible" : "hidden",
          labelColor: LABEL,
          labelSize: 11,
          ...(attributes.kind !== "contains" && {
            head: "arrow",
            parallelPath: "curved",
          }),
        };
        if (!graphState.isFocused && !graphState.hasHovered)
          return { ...style, opacity: 0.52 };
        return state.isHighlighted
          ? { ...style, size: data.size + 0.8, zIndex: 2 }
          : { ...style, visibility: "hidden" };
      },
    });
    renderer.current = sigma;
    const adjustToHeight = () => {
      const compact = element.clientHeight < 150;
      setShort(compact);
      const padding = compact ? 8 : Math.min(48, element.clientHeight / 5);
      if (sigma.getSetting("stagePadding") !== padding)
        sigma.setSetting("stagePadding", padding);
    };
    const resize = new ResizeObserver(adjustToHeight);
    resize.observe(element);
    adjustToHeight();
    // Lets native UI checks find dots on the canvas.
    if (import.meta.env.DEV) Object.assign(window, { __armetiqMap: sigma });
    paint(sigma, focus.current);
    const setHovered = (node: string | null) => {
      focus.current.hovered = node;
      element.style.cursor = node ? "pointer" : "";
      element.dataset.hovered = node ?? "";
      paint(sigma, focus.current);
    };
    sigma.on("enterNode", ({ node }) => setHovered(node));
    sigma.on("leaveNode", () => setHovered(null));
    sigma.on("clickNode", ({ node, event }) => {
      const { original } = event;
      const toggle =
        "ctrlKey" in original &&
        (original.ctrlKey || original.metaKey || original.shiftKey);
      const current = handlers.current.selectedIds;
      handlers.current.onSelect(
        toggle
          ? current.includes(node)
            ? current.filter((id) => id !== node)
            : [...current, node]
          : current.length === 1 && current[0] === node
            ? []
            : [node],
      );
    });
    sigma.on("clickStage", () => handlers.current.onSelect([]));
    sigma.on("doubleClickNode", ({ node, preventSigmaDefault }) => {
      preventSigmaDefault();
      handlers.current.onOpen(node);
    });
    const stop =
      graph.order > 1
        ? runLayout(graph, positions.current, () => setArranging(false))
        : () => undefined;
    return () => {
      resize.disconnect();
      stop();
      renderer.current = null;
      sigma.kill();
    };
  }, [graph]);

  useEffect(() => {
    const sigma = renderer.current;
    if (!sigma) return;
    const next = new Set(selectedIds.filter((id) => graph.hasNode(id)));
    const previous = focus.current.selected;
    sigma.setNodesState(
      [...previous].filter((id) => !next.has(id)),
      { isSelected: false },
    );
    sigma.setNodesState([...next], { isSelected: true });
    focus.current.selected = next;
  }, [graph, selectedIds]);

  useEffect(() => {
    const sigma = renderer.current;
    focus.current.matches = matches;
    if (!sigma) return;
    paint(sigma, focus.current);
    const first = matches.values().next().value;
    const target = first && sigma.getNodeDisplayData(first);
    if (target)
      void sigma
        .getCamera()
        .animate(
          { x: target.x, y: target.y, ratio: 0.35 },
          { duration: reduceMotion() ? 0 : 400 },
        );
  }, [matches]);

  useEffect(() => {
    if (!fitRequest) return;
    void renderer.current
      ?.getCamera()
      .animate(DEFAULT_CAMERA_STATE, { duration: reduceMotion() ? 0 : 300 });
  }, [fitRequest]);

  const summary = useMemo(() => {
    const kinds = new Set(graph.mapNodes((_, { kind }) => kind));
    const links = new Set(graph.mapEdges((_, { kind }) => kind));
    if (kinds.has("file")) kinds.add("folder");
    const files = graph.filterNodes((_, { kind }) => kind === "file").length;
    const folders = graph.filterNodes(
      (_, { kind }) => kind === "folder",
    ).length;
    const relationshipCount = graph.filterEdges(
      (_, { kind }) => kind !== "contains",
    ).length;
    return {
      folders,
      files,
      relationshipCount,
      legend: mapLegend.filter((item) =>
        "kind" in item ? kinds.has(item.kind) : links.has(item.edge),
      ),
    };
  }, [graph]);
  const description = `${summary.folders} ${summary.folders === 1 ? "folder" : "folders"} · ${summary.files} ${summary.files === 1 ? "file" : "files"} · ${summary.relationshipCount} ${summary.relationshipCount === 1 ? "link" : "links"}`;

  return (
    <div className="absolute inset-0 bg-[#0b0d14]">
      <div
        ref={container}
        role="img"
        aria-label={`Workspace map: ${description}. Use Cards to browse with the keyboard.`}
        className={`absolute inset-0 ${short || (arranging && reduceMotion()) ? "invisible" : "visible"}`}
      />
      {!short && (
        <div className="pointer-events-none absolute bottom-3 left-3 flex max-w-[calc(100%-1.5rem)] flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {summary.legend.map((item) => (
            <span key={item.name} className="flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className={
                  "edge" in item
                    ? "h-0.5 w-3 rounded-full"
                    : "size-2 rounded-full"
                }
                style={{ background: item.color }}
              />
              {item.name}
            </span>
          ))}
        </div>
      )}
      <p
        role="status"
        className={`pointer-events-none absolute text-xs text-muted-foreground ${short ? "inset-0 flex items-center justify-center px-3 text-center" : "top-3 right-3"}`}
      >
        {arranging
          ? "Arranging map…"
          : querying && !matches.size
            ? "Nothing matches your search."
            : short
              ? `${description} · Enlarge this pane to see the map, or switch to Cards.`
              : description}
      </p>
    </div>
  );
}
