import { type OnMove, useReactFlow, type Viewport } from "@xyflow/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CodeNode } from "./code-graph-model";

const FOCUS_ZOOM = 1.12;
const OVERVIEW_ZOOM = 0.88;
const ITEM_ZOOM = 1; // Between both thresholds, so the level stays put.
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
  x: node.column * 216 + 80,
  y: node.row * 84 + 30,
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

function overviewCenter(nodes: CodeNode[], width: number, height: number) {
  if (!nodes.length) return undefined;
  let left = Infinity;
  let right = -Infinity;
  let top = Infinity;
  let bottom = -Infinity;
  for (const node of nodes) {
    left = Math.min(left, node.column * 216);
    right = Math.max(right, node.column * 216 + 160);
    top = Math.min(top, node.row * 84);
    bottom = Math.max(bottom, node.row * 84 + 64);
  }
  return {
    x: (left + right) / 2,
    y: (top + bottom) / 2,
    zoom: Math.max(
      0.025,
      Math.min(
        0.82,
        (width - 72) / (right - left),
        (height - 72) / (bottom - top),
      ),
    ),
  };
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
  fitted: { current: boolean },
  moveCamera: (x: number, y: number, zoom: number) => void,
) {
  const { getViewport } = useReactFlow();
  const lastSize = useRef({ width, height });
  useEffect(() => {
    const previous = lastSize.current;
    lastSize.current = { width, height };
    if (
      !previous.width ||
      (width === previous.width && height === previous.height)
    )
      return;
    if (!fitted.current) {
      const { x, y, zoom } = getViewport();
      moveCamera(
        (previous.width / 2 - x) / zoom,
        (previous.height / 2 - y) / zoom,
        zoom,
      );
      return;
    }
    const target = overviewCenter(nodes, width, height);
    if (target) moveCamera(target.x, target.y, target.zoom);
  }, [width, height, nodes, fitted, moveCamera, getViewport]);
}

export function useWorkspaceViewport(
  projects: CodeNode[],
  nodes: CodeNode[],
  onFocusChange: () => void,
) {
  const { setCenter, getViewport } = useReactFlow();
  const { frame, width, height } = useCanvasSize();
  const fitted = useRef(true);
  const focusRef = useRef("");
  const cameraMove = useRef<symbol | null>(null);
  const transition = useRef<symbol | null>(null);
  const [focus, setFocus] = useState("");
  const [faded, setFaded] = useState(false);
  const [viewport, setViewport] = useState<Viewport>({ x: 0, y: 0, zoom: 1 });
  const updateFocus = (path: string) => {
    if (focusRef.current === path) return;
    focusRef.current = path;
    setFocus(path);
    onFocusChange();
  };

  const moveCamera = useCallback(
    (x: number, y: number, zoom: number) => {
      const move = Symbol();
      cameraMove.current = move;
      const finish = () => {
        if (cameraMove.current === move) cameraMove.current = null;
      };
      void setCenter(x, y, { zoom }).then(finish, finish);
    },
    [setCenter],
  );

  useResizeCamera(width, height, nodes, fitted, moveCamera);

  /** Fades the current level out, swaps to `path`, then fades the new level in.
   * Without a target the camera returns to where it started. */
  async function transitionTo(
    path: string,
    target: Camera | undefined,
    direction: Direction,
  ) {
    const token = Symbol();
    transition.current = token;
    const current = () => transition.current === token;
    const motion = !reduceMotion();
    const start = getViewport();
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
      updateFocus(path);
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
    zoom = FOCUS_ZOOM,
    direction: Direction = "in",
  ) {
    fitted.current = false;
    void transitionTo(project.id, { ...center(project), zoom }, direction);
  }

  function openFolder(path: string) {
    if (focusRef.current === path) return;
    const deeper = path.startsWith(focusRef.current);
    void transitionTo(path, undefined, deeper ? "in" : "out");
  }

  /** Leaves the current level and centers the overview on a project, package or API. */
  function focusItem(node: CodeNode) {
    if (node.kind === "repository") {
      showProject(node, FOCUS_ZOOM, "jump");
      return;
    }
    fitted.current = false;
    void transitionTo("", { ...center(node), zoom: ITEM_ZOOM }, "jump");
  }

  const onMoveEnd: OnMove = (event, next) => {
    setViewport(next);
    if (transition.current) return;
    // Buttons set the semantic level directly; do not infer it from their camera event.
    if (!event && cameraMove.current) return;
    if (event) fitted.current = false;
    if (next.zoom <= OVERVIEW_ZOOM) {
      if (focusRef.current) void transitionTo("", undefined, "none");
      return;
    }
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

  function showOverview() {
    fitted.current = true;
    void transitionTo("", overviewCenter(nodes, width, height), "out");
  }

  const bounds = useMemo(
    () => ({
      left: -viewport.x / viewport.zoom,
      top: -viewport.y / viewport.zoom,
      right: (width - viewport.x) / viewport.zoom,
      bottom: (height - viewport.y) / viewport.zoom,
    }),
    [viewport, width, height],
  );

  return {
    frame,
    focus,
    faded,
    openFolder,
    focusItem,
    showProject,
    showOverview,
    onMoveEnd,
    bounds,
  };
}
