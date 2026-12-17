import type { CodeEdge, CodeNode } from "./code-graph-model";

/** Grid spacing between cards, in flow units. */
export const COLUMN_WIDTH = 240;
/** Card width, in flow units; the gap to the next column carries edges and labels. */
export const CARD_WIDTH = 200;
export const ROW_HEIGHT = 84;

export type VisibleGraph = { nodes: CodeNode[]; edges: CodeEdge[] };

/** A Cards line shares its space with every relationship on the same pair of handles. */
export function cardLines(edges: CodeEdge[]) {
  const lines = new Map<string, CodeEdge>();
  for (const edge of edges) {
    const key =
      edge.kind === "contains"
        ? edge.id
        : JSON.stringify([edge.source, edge.target]);
    const line = lines.get(key);
    lines.set(
      key,
      line
        ? {
            ...line,
            label: [...new Set([line.label, edge.label])].join(" · "),
            description: `${line.description}\n${edge.description}`,
          }
        : edge,
    );
  }
  return [...lines.values()];
}

/** Trace consumers and providers separately, so a shared dependency does not light up unrelated branches. */
export function traceGraph(edges: CodeEdge[], seeds: ReadonlySet<string>) {
  const nodes = new Set(seeds);
  const links = new Set<string>();
  if (!seeds.size) return { nodes, links };
  for (const [from, to] of [
    ["source", "target"],
    ["target", "source"],
  ] as const) {
    const outgoing = new Map<string, CodeEdge[]>();
    for (const edge of edges) {
      // Containment would light up every sibling through the parent.
      if (edge.kind === "contains") continue;
      const adjacent = outgoing.get(edge[from]);
      if (adjacent) adjacent.push(edge);
      else outgoing.set(edge[from], [edge]);
    }
    const queue = [...seeds];
    const seen = new Set(seeds);
    for (const id of queue) {
      for (const edge of outgoing.get(id) ?? []) {
        links.add(edge.id);
        const next = edge[to];
        if (seen.has(next)) continue;
        seen.add(next);
        nodes.add(next);
        queue.push(next);
      }
    }
  }
  return { nodes, links };
}

export function filterGraph(graph: VisibleGraph, filter: string) {
  if (!filter) return graph;
  const matches = new Set(
    graph.nodes
      .filter(({ label, subtitle, id }) =>
        [label, subtitle, id].some((value) =>
          value?.toLowerCase().includes(filter),
        ),
      )
      .map(({ id }) => id),
  );
  const projectIds = new Set(
    graph.nodes.filter(({ kind }) => kind === "repository").map(({ id }) => id),
  );
  const visible = new Set(matches);
  for (const { source, target } of graph.edges) {
    if (matches.has(source) && projectIds.has(target)) visible.add(target);
    if (matches.has(target) && projectIds.has(source)) visible.add(source);
  }
  return {
    nodes: graph.nodes.filter(({ id }) => visible.has(id)),
    edges: graph.edges.filter(
      ({ source, target }) => visible.has(source) && visible.has(target),
    ),
  };
}
