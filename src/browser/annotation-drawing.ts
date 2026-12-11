import type { InspectBox } from "./browser-client";

export type DrawTool = "pin" | "rectangle" | "ellipse" | "arrow" | "pen";
export type DrawPoint = { x: number; y: number };

export type MarkDrawing = {
  kind: DrawTool;
  box: InspectBox;
  path: string;
  target?: DrawPoint;
};

type Bounds = { width: number; height: number };

function enclosingBox(
  points: readonly DrawPoint[],
  first: DrawPoint,
): InspectBox {
  let left = first.x;
  let right = first.x;
  let top = first.y;
  let bottom = first.y;
  for (const { x, y } of points) {
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function fitBox(box: InspectBox, bounds: Bounds, minSize: number): InspectBox {
  const width = Math.min(bounds.width, Math.max(minSize, box.width));
  const height = Math.min(bounds.height, Math.max(minSize, box.height));
  return {
    x: Math.max(
      0,
      Math.min(box.x + (box.width - width) / 2, bounds.width - width),
    ),
    y: Math.max(
      0,
      Math.min(box.y + (box.height - height) / 2, bounds.height - height),
    ),
    width,
    height,
  };
}

function ellipsePath({ x, y, width, height }: InspectBox) {
  const rx = width / 2;
  const ry = height / 2;
  const cy = y + ry;
  return `M${x},${cy} a${rx},${ry} 0 1 0 ${width},0 a${rx},${ry} 0 1 0 ${-width},0 Z`;
}

const coordinates = ({ x, y }: DrawPoint) => `${x},${y}`;

/** Draw in page CSS pixels so both the preview and exported image use one path. */
export function makeDrawing(
  tool: DrawTool,
  points: readonly DrawPoint[],
  bounds: Bounds,
): MarkDrawing {
  const first = points[0] ?? { x: 0, y: 0 };
  const last = points.at(-1) ?? first;
  const box = enclosingBox([last], first);

  if (
    tool === "pin" ||
    (tool === "rectangle" && box.width < 6 && box.height < 6)
  ) {
    const pin = fitBox({ ...first, width: 0, height: 0 }, bounds, 16);
    return { kind: "pin", box: pin, path: ellipsePath(pin) };
  }
  if (tool === "ellipse" || tool === "rectangle") {
    const area = fitBox(box, bounds, 4);
    return {
      kind: tool,
      box: area,
      path:
        tool === "ellipse"
          ? ellipsePath(area)
          : `M${coordinates(area)} h${area.width} v${area.height} h${-area.width} Z`,
    };
  }
  if (tool === "pen") {
    const ink = enclosingBox(points, first);
    if (ink.width || ink.height) {
      return {
        kind: tool,
        box: ink,
        path: `M${points.map(coordinates).join(" L")}`,
      };
    }
    const dot = fitBox(ink, bounds, 2);
    return { kind: tool, box: dot, path: ellipsePath(dot) };
  }

  const dx = last.x - first.x;
  const dy = last.y - first.y;
  const length = Math.hypot(dx, dy);
  if (length < 2) {
    const dot = fitBox(box, bounds, 2);
    return { kind: tool, box: dot, path: ellipsePath(dot), target: last };
  }
  const head = Math.min(12, length / 2) / length;
  const backX = last.x - dx * head;
  const backY = last.y - dy * head;
  const wingX = (dy * head) / 2;
  const wingY = (dx * head) / 2;
  const clip = (x: number, y: number) => ({
    x: Math.max(0, Math.min(x, bounds.width)),
    y: Math.max(0, Math.min(y, bounds.height)),
  });
  const left = clip(backX - wingX, backY + wingY);
  const right = clip(backX + wingX, backY - wingY);
  return {
    kind: tool,
    box: enclosingBox([last, left, right], first),
    path: `M${coordinates(first)} L${coordinates(last)} M${coordinates(left)} L${coordinates(last)} L${coordinates(right)}`,
    target: last,
  };
}

export function drawingPath(drawing: MarkDrawing): string {
  return drawing.path;
}
