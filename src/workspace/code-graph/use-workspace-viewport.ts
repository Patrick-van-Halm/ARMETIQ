import { type OnMove, useReactFlow, type Viewport } from "@xyflow/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CodeNode } from "./code-graph-model";
import { CARD_WIDTH, COLUMN_WIDTH, ROW_HEIGHT } from "./graph-paths";
import type { CameraLocation } from "./graph-view-state";

export const OVERVIEW_MIN_FIT = 0.8;
export const OVERVIEW_MAX_FIT = 0.95;

const FOCUS_ZOOM = 1.12;
const OVERVIEW_ZOOM = 0.88;
const ITEM_ZOOM = 1; // Between both thresholds, so the level stays put.
// The project card plus an edge chip on each side, in flow units.
const PROJECT_ROW_WIDTH = CARD_WIDTH + 220;
// Narrow panes zoom out to fit that row, but stay above OVERVIEW_ZOOM.
const NARROW_FOCUS_ZOOM = 0.9;
const FADE_MS = 150; // Matches the frame's duration-150.
const ZOOM_IN_MS = 240;

/** in: going deeper, out: going up, jump: to an unrelated item, none: fade only. */
type Direction = "in" | "out" | "jump" | "none";
type Camera = { x: number; y: number; zoom: number };

const leaveScale: Record<Direction, number> = {
  in: 1.25,
  out: 0.75,
  jump: 0.75,
  none: 1,
};
const enterScale: Record<Direction, number> = {
  in: 0.8,
  out: 1.25,
  jump: 0.8,
  none: 1,
};

const wait = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
const nextFrame = () =>
  new Promise<void>((resolve) => {
    requestAnimationFrame(() => resolve());
  });
const reduceMotion = () =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const center = (node: CodeNode) => ({
  x: node.column * COLUMN_WIDTH + CARD_WIDTH / 2,
  y: node.row * ROW_HEIGHT + 30,
});

function findProject(projects: CodeNode[], point: { x: number; y: number }) {
  let nearest: CodeNode | undefined;
  let distance = 55;
  for (const project of projects) {
    const anchor = center(project);
    const delta = Math.hypot((anchor.x - point.x) * 0.45, anchor.y - point.y);
    if (delta < distance) {
      nearest = project;
      distance = delta;
    }
  }
  return nearest;
}

function overviewCenter(
  nodes: CodeNode[],
  width: number,
  height: number,
  fitAll = false,
) {
  if (!nodes.length) return undefined;
  let left = Infinity;
  let right = -Infinity;
  let top = Infinity;
  let bottom = -Infinity;
  for (const node of nodes) {
    left = Math.min(left, node.column * COLUMN_WIDTH);
    right = Math.max(right, node.column * COLUMN_WIDTH + CARD_WIDTH);
    top = Math.min(top, node.row * ROW_HEIGHT);
    bottom = Math.max(bottom, node.row * ROW_HEIGHT + 64);
  }
  const zoom = Math.max(
    fitAll ? 0.025 : OVERVIEW_MIN_FIT,
    Math.min(
      fitAll ? 1.2 : OVERVIEW_MAX_FIT,
      (width - 72) / (right - left),
      (height - 72) / (bottom - top),
    ),
  );
  // Large graphs start at the upper left rather than shrinking labels or hiding the first column.
  return {
    x: Math.min((left + right) / 2, left + Math.max(0, width / 2 - 40) / zoom),
    y: Math.min((top + bottom) / 2, top + Math.max(0, height / 2 - 24) / zoom),
    zoom,
  };
}

/** The zoom at which every card of a level fits the pane. */
function fitZoom(nodes: CodeNode[], width: number, height: number) {
  const cards = nodes.filter(({ kind }) => kind !== "boundary");
  if (!cards.length || !width || !height) return Infinity;
  const columns = cards.map(({ column }) => column * COLUMN_WIDTH);
  const rows = cards.map(({ row }) => row * ROW_HEIGHT);
  return Math.min(
    (width - 72) / (Math.max(...columns) + CARD_WIDTH - Math.min(...columns)),
    (height - 72) / (Math.max(...rows) + 64 - Math.min(...rows)),
  );
}

/** `0:src/app` → `0:src` → `0:` → the overview (""). */
function parentLevel(focus: string) {
  const colon = focus.indexOf(":") + 1;
  const path = focus.slice(colon);
  if (!path) return "";
  const slash = path.lastIndexOf("/");
  return focus.slice(0, colon) + (slash < 0 ? "" : path.slice(0, slash));
}

// Leave space for files without pushing the project card above a short canvas.
function projectOffset(height: number, zoom: number) {
  return Math.max(0, Math.min(height / (4 * zoom), height / (2 * zoom) - 36));
}

function useCanvasSize() {
  const frame = useRef<HTMLDivElement>(null);
  const [{ width, height }, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      setSize({ width: element.clientWidth, height: element.clientHeight });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { frame, width, height };
}

/** Refits the overview, or keeps the focused view centered, when the pane resizes. */
function useResizeCamera(
  width: number,
  height: number,
  nodes: CodeNode[],
  fittedRef: { current: boolean },
  moveCamera: (x: number, y: number, zoom: number) => void,
  focus: string,
  transition: { current: symbol | null },
) {
  const { getViewport } = useReactFlow();
  const lastSize = useRef({ width, height });
  useEffect(() => {
    const previous = lastSize.current;
    lastSize.current = { width, height };
    if (
      transition.current ||
      (width === previous.width && height === previous.height)
    )
      return;
    if (!fittedRef.current) {
      if (!previous.width || !previous.height) return;
      const { x, y, zoom } = getViewport();
      const delta = focus
        ? projectOffset(height, zoom) - projectOffset(previous.height, zoom)
        : 0;
      moveCamera(
        (previous.width / 2 - x) / zoom,
        (previous.height / 2 - y) / zoom + delta,
        zoom,
      );
      return;
    }
    const target = overviewCenter(nodes, width, height);
    if (target) moveCamera(target.x, target.y, target.zoom);
  }, [
    width,
    height,
    nodes,
    fittedRef,
    moveCamera,
    getViewport,
    focus,
    transition,
  ]);
}

export function useWorkspaceViewport(
  projects: CodeNode[],
  nodes: CodeNode[],
  initial: CameraLocation,
  onNavigate: (previous: CameraLocation) => void,
) {
  const {
    setCenter,
    getViewport,
    setViewport: moveToViewport,
  } = useReactFlow();
  const { frame, width, height } = useCanvasSize();
  const fitted = useRef(!initial.viewport && !initial.focus);
  const focusRef = useRef(initial.focus);
  const cameraMove = useRef<symbol | null>(null);
  const transition = useRef<symbol | null>(null);
  const [focus, setFocus] = useState(initial.focus);
  const [faded, setFaded] = useState(false);
  const [viewport, setViewport] = useState<Viewport | null>(initial.viewport);
  const updateFocus = (path: string) => {
    focusRef.current = path;
    setFocus(path);
  };

  function snapshot(): CameraLocation {
    return {
      focus: focusRef.current,
      viewport: viewport ? getViewport() : null,
    };
  }

  const moveCamera = useCallback(
    (x: number, y: number, zoom: number) => {
      const move = Symbol();
      cameraMove.current = move;
      const finish = () => {
        if (cameraMove.current !== move) return;
        cameraMove.current = null;
        setViewport(getViewport());
      };
      void setCenter(x, y, { zoom }).then(finish, finish);
    },
    [getViewport, setCenter],
  );

  useResizeCamera(width, height, nodes, fitted, moveCamera, focus, transition);

  /** Fades the current level out, swaps to `path`, then fades the new level in.
   * Without a target the camera returns to where it started. */
  async function transitionTo(
    path: string,
    target: Camera | undefined,
    direction: Direction,
    onArrive?: () => void,
  ) {
    const token = Symbol();
    transition.current = token;
    const current = () => transition.current === token;
    const motion = !reduceMotion();
    const start = getViewport();
    const previous = { focus: focusRef.current, viewport: start };
    const end = target ?? {
      x: (width / 2 - start.x) / start.zoom,
      y: (height / 2 - start.y) / start.zoom,
      zoom: start.zoom,
    };
    try {
      setFaded(true);
      if (motion && direction !== "none") {
        await setCenter(
          (width / 2 - start.x) / start.zoom,
          (height / 2 - start.y) / start.zoom,
          { zoom: start.zoom * leaveScale[direction], duration: FADE_MS },
        );
      } else if (motion) {
        await wait(FADE_MS);
      }
      if (!current()) return;
      onNavigate(previous);
      updateFocus(path);
      onArrive?.();
      await setCenter(end.x, end.y, {
        zoom: end.zoom * (motion ? enterScale[direction] : 1),
      });
      // Boundary links are placed from the final view, not the entry zoom.
      setViewport({
        x: width / 2 - end.x * end.zoom,
        y: height / 2 - end.y * end.zoom,
        zoom: end.zoom,
      });
      await nextFrame();
      if (!current()) return;
      setFaded(false);
      if (motion && direction !== "none") {
        await setCenter(end.x, end.y, {
          zoom: end.zoom,
          duration: ZOOM_IN_MS,
        });
      }
    } finally {
      if (current()) {
        transition.current = null;
        setFaded(false);
      }
    }
  }

  function showProject(
    project: CodeNode,
    requested?: number,
    direction: Direction = "in",
  ) {
    fitted.current = false;
    const zoom =
      requested ??
      Math.max(
        NARROW_FOCUS_ZOOM,
        Math.min(FOCUS_ZOOM, width / PROJECT_ROW_WIDTH),
      );
    const { x, y } = center(project);
    void transitionTo(
      project.id,
      { x, y: y + projectOffset(height, zoom), zoom },
      direction,
    );
  }

  function openFolder(path: string) {
    if (focusRef.current === path) return;
    const deeper = path.startsWith(focusRef.current);
    void transitionTo(path, undefined, deeper ? "in" : "out");
  }

  /** Leaves the current level and centers the overview on a project, package or API. */
  function focusItem(node: CodeNode, onArrive?: () => void) {
    if (node.kind === "repository") {
      showProject(node, undefined, "jump");
      return;
    }
    fitted.current = false;
    void transitionTo(
      "",
      { ...center(node), zoom: ITEM_ZOOM },
      "jump",
      onArrive,
    );
  }

  /** `level` is the cards on screen; zooming out past their fit goes up one level. */
  const onMoveEnd = (
    event: Parameters<OnMove>[0],
    next: Viewport,
    level: CodeNode[],
  ) => {
    if (transition.current) return;
    setViewport(next);
    // Buttons set the semantic level directly; do not infer it from their camera event.
    if (!event && cameraMove.current) return;
    if (event) fitted.current = false;
    if (viewport?.zoom === next.zoom) return;
    const zoomedOut = (viewport?.zoom ?? next.zoom) > next.zoom;
    // Large levels can be zoomed out until all their cards show; only then go up.
    const leaveAt = Math.min(
      OVERVIEW_ZOOM,
      fitZoom(level, width, height) * 0.8,
    );
    if (focusRef.current && zoomedOut && next.zoom <= leaveAt) {
      const parent = parentLevel(focusRef.current);
      if (!parent) {
        showOverview(nodes);
        return;
      }
      // Arrive at the usual zoom, so the next scroll doesn't skip another level.
      void transitionTo(
        parent,
        {
          x: (width / 2 - next.x) / next.zoom,
          y: (height / 2 - next.y) / next.zoom,
          zoom: Math.max(next.zoom, ITEM_ZOOM),
        },
        "out",
      );
      return;
    }
    if (next.zoom <= OVERVIEW_ZOOM) return;
    if (focusRef.current || next.zoom < FOCUS_ZOOM) return;
    const rect = frame.current?.getBoundingClientRect();
    const pointer = event instanceof WheelEvent && rect;
    const point = {
      x:
        ((pointer ? event.clientX - rect.left : width / 2) - next.x) /
        next.zoom,
      y:
        ((pointer ? event.clientY - rect.top : height / 2) - next.y) /
        next.zoom,
    };
    const nearest = findProject(projects, point);
    if (nearest) showProject(nearest, next.zoom, "none");
  };

  function showOverview(overviewNodes: CodeNode[], onArrive?: () => void) {
    fitted.current = true;
    void transitionTo(
      "",
      overviewCenter(overviewNodes, width, height),
      "out",
      onArrive,
    );
  }

  function fit(nodesToFit: CodeNode[]) {
    cancelTransition();
    fitted.current = false;
    const target = overviewCenter(
      nodesToFit.filter(({ kind }) => kind !== "boundary"),
      width,
      height,
      true,
    );
    if (target) moveCamera(target.x, target.y, target.zoom);
  }

  function restore(location: CameraLocation) {
    cancelTransition();
    updateFocus(location.focus);
    if (!location.viewport) return;
    fitted.current = false;
    setViewport(location.viewport);
    const move = Symbol();
    cameraMove.current = move;
    const finish = () => {
      if (cameraMove.current === move) cameraMove.current = null;
    };
    void moveToViewport(location.viewport).then(finish, finish);
  }

  function cancelTransition() {
    transition.current = null;
    setFaded(false);
  }

  const bounds = useMemo(() => {
    const { x, y, zoom } = viewport ?? { x: 0, y: 0, zoom: 1 };
    return {
      left: -x / zoom,
      top: -y / zoom,
      right: (width - x) / zoom,
      bottom: (height - y) / zoom,
    };
  }, [viewport, width, height]);

  return {
    frame,
    focus,
    viewport,
    snapshot,
    restore,
    fit,
    faded,
    openFolder,
    focusItem,
    showProject,
    showOverview,
    onMoveEnd,
    bounds,
  };
}
