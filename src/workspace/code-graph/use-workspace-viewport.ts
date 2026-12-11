import { type OnMove, useReactFlow, type Viewport } from "@xyflow/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CodeNode } from "./code-graph-model";

const FOCUS_ZOOM = 1.12;
const OVERVIEW_ZOOM = 0.88;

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

function useOverviewResize(
  width: number,
  height: number,
  nodes: CodeNode[],
  fitted: { current: boolean },
  moveCamera: (x: number, y: number, zoom: number) => void,
) {
  const lastSize = useRef({ width, height });
  useEffect(() => {
    const previous = lastSize.current;
    lastSize.current = { width, height };
    if (
      !fitted.current ||
      !previous.width ||
      (width === previous.width && height === previous.height)
    )
      return;
    const target = overviewCenter(nodes, width, height);
    if (target) moveCamera(target.x, target.y, target.zoom);
  }, [width, height, nodes, fitted, moveCamera]);
}

export function useWorkspaceViewport(
  projects: CodeNode[],
  nodes: CodeNode[],
  onFocusChange: () => void,
) {
  const { setCenter } = useReactFlow();
  const { frame, width, height } = useCanvasSize();
  const fitted = useRef(true);
  const focusRef = useRef("");
  const cameraMove = useRef<symbol | null>(null);
  const [focus, setFocus] = useState("");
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

  useOverviewResize(width, height, nodes, fitted, moveCamera);

  function showProject(project: CodeNode, zoom = FOCUS_ZOOM) {
    fitted.current = false;
    updateFocus(project.id);
    const point = center(project);
    setViewport({
      x: width / 2 - point.x * zoom,
      y: height / 2 - point.y * zoom,
      zoom,
    });
    moveCamera(point.x, point.y, zoom);
  }

  const onMoveEnd: OnMove = (event, next) => {
    setViewport(next);
    // Buttons set the semantic level directly; do not infer it from their camera event.
    if (!event && cameraMove.current) return;
    if (event) fitted.current = false;
    if (next.zoom <= OVERVIEW_ZOOM) {
      if (focusRef.current) updateFocus("");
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
    if (nearest) showProject(nearest, next.zoom);
  };

  function showOverview() {
    fitted.current = true;
    updateFocus("");
    const target = overviewCenter(nodes, width, height);
    if (target) moveCamera(target.x, target.y, target.zoom);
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
    updateFocus,
    showProject,
    showOverview,
    onMoveEnd,
    bounds,
  };
}
