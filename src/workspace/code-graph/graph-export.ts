import type { CodeNode } from "./code-graph-model";
import {
  CARD_WIDTH,
  COLUMN_WIDTH,
  cardLines,
  ROW_HEIGHT,
  traceGraph,
  type VisibleGraph,
} from "./graph-paths";

function svgElement<K extends keyof SVGElementTagNameMap>(
  name: K,
  attributes: Record<string, string | number>,
) {
  const element = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [key, value] of Object.entries(attributes))
    element.setAttribute(key, String(value));
  return element;
}

function position(node: CodeNode) {
  return {
    x: node.column * COLUMN_WIDTH,
    y: node.row * ROW_HEIGHT,
    width: node.boundary?.width ?? CARD_WIDTH,
    height: node.boundary
      ? 28
      : node.subtitle || node.kind === "folder"
        ? 56
        : 38,
  };
}

function addLabel(
  svg: SVGSVGElement,
  text: string,
  attrs: Record<string, string | number>,
) {
  const label = svgElement("text", attrs);
  label.textContent = text;
  svg.append(label);
}

const shorten = (text: string, limit: number) =>
  text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;

/** Export the whole filtered graph, including cards outside the viewport. */
export function exportGraphImage(
  graph: VisibleGraph,
  selected: readonly string[],
) {
  const { nodes, edges } = graph;
  if (!nodes.length) return;
  const cards = new Map(nodes.map((node) => [node.id, position(node)]));
  const trace = traceGraph(edges, new Set(selected));
  let left = Infinity;
  let right = -Infinity;
  let top = Infinity;
  let bottom = -Infinity;
  for (const { x, y, width, height } of cards.values()) {
    left = Math.min(left, x - 24);
    right = Math.max(right, x + width + 24);
    top = Math.min(top, y - 24);
    bottom = Math.max(bottom, y + height + 24);
  }
  const styles = getComputedStyle(document.documentElement);
  const color = (name: string) => styles.getPropertyValue(`--${name}`).trim();
  const foreground = color("foreground");
  const muted = color("muted-foreground");
  const primary = color("primary");
  const card = color("card");
  const svg = svgElement("svg", {
    viewBox: `${left} ${top} ${right - left} ${bottom - top}`,
    width: right - left,
    height: bottom - top,
    "font-family": "system-ui, sans-serif",
  });
  svg.append(
    svgElement("rect", {
      x: left,
      y: top,
      width: right - left,
      height: bottom - top,
      fill: color("background"),
    }),
  );
  for (const edge of cardLines(edges)) {
    const source = cards.get(edge.source);
    const target = cards.get(edge.target);
    if (!source || !target) continue;
    if (edge.kind === "contains") {
      const x = source.x + source.width / 2;
      const fromY = source.y + source.height;
      const endX = target.x + target.width / 2;
      const bend = fromY + 14;
      svg.append(
        svgElement("path", {
          d: `M${x},${fromY} V${bend} H${endX} V${target.y}`,
          fill: "none",
          stroke: muted,
          "stroke-opacity": 0.35,
          "stroke-dasharray": "3 4",
        }),
      );
      continue;
    }
    const direction = target.x < source.x ? -1 : 1;
    const x = source.x + (direction === 1 ? source.width : 0);
    const y = source.y + source.height / 2;
    const endX = target.x + (direction === 1 ? 0 : target.width);
    const endY = target.y + target.height / 2;
    const control = Math.max(28, Math.abs(endX - x) / 2) * direction;
    const highlighted = trace.links.has(edge.id);
    const stroke = highlighted ? primary : muted;
    svg.append(
      svgElement("path", {
        d: `M${x},${y} C${x + control},${y} ${endX - control},${endY} ${endX},${endY}`,
        fill: "none",
        stroke,
        "stroke-width": highlighted ? 2 : 1.25,
      }),
      svgElement("path", {
        d: `M${endX},${endY} l${-6 * direction},-4 v8 z`,
        fill: stroke,
      }),
    );
    if (highlighted || edges.length <= 40) {
      addLabel(svg, edge.label, {
        x: (x + endX) / 2,
        y: (y + endY) / 2 - 3,
        "text-anchor": "middle",
        fill: foreground,
        "font-size": 10,
        stroke: color("background"),
        "stroke-width": 4,
        "paint-order": "stroke",
      });
    }
  }
  const selection = new Set(selected);
  for (const node of nodes) {
    const { x, y, width, height } = position(node);
    const group = svgElement("rect", {
      x,
      y,
      width,
      height,
      rx: 8,
      fill: card,
      stroke: selection.has(node.id) ? primary : color("border"),
    });
    const title = svgElement("title", {});
    title.textContent = node.label;
    group.append(title);
    svg.append(group);
    addLabel(svg, shorten(node.label, Math.floor((width - 20) / 7)), {
      x: x + 10,
      y: y + (node.boundary ? 18 : 23),
      fill: foreground,
      "font-size": 13,
    });
    const subtitle =
      node.kind === "folder" ? `${node.fileCount} files` : node.subtitle;
    if (subtitle)
      addLabel(svg, shorten(subtitle, 24), {
        x: x + 10,
        y: y + 42,
        fill: muted,
        "font-size": 11,
      });
  }
  const image = new Blob([new XMLSerializer().serializeToString(svg)], {
    type: "image/svg+xml",
  });
  const url = URL.createObjectURL(image);
  const link = document.createElement("a");
  link.href = url;
  link.download = "code-graph.svg";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
