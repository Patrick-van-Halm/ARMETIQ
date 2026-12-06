import type { GraphContextItem } from "../code-graph/graph-context";
import type { GraphSelection } from "./api-map-graph-canvas";
import type { Graph } from "./api-map-graph-model";
import type { Contract, Site } from "./api-map-model";

const MAX_CONTRACTS = 25;

const sites = (list: Site[]) =>
  list.length
    ? list
        .slice(0, 3)
        .map(({ repo, file, line }) => `${repo.label}/${file}:${line}`)
        .join(", ")
    : "none found";

const describe = (contract: Contract) =>
  `${`${contract.method} ${contract.name}`.trim()} (${contract.status}); served by ${sites(contract.providers)}; called from ${sites(contract.consumers)}`;

const list = (contracts: Contract[]) =>
  [
    ...contracts
      .slice(0, MAX_CONTRACTS)
      .map((contract) => `- ${describe(contract)}`),
    ...(contracts.length > MAX_CONTRACTS
      ? [`- …and ${contracts.length - MAX_CONTRACTS} more`]
      : []),
  ].join("\n");

/** The API tab's selection, described for the agent. */
export function apiContext(
  graph: Graph,
  selection: GraphSelection,
  contract: Contract | undefined,
): GraphContextItem[] {
  if (contract)
    return [
      {
        id: `contract:${contract.id}`,
        label: `${contract.method} ${contract.name}`.trim(),
        detail: describe(contract),
      },
    ];
  if (selection?.kind === "node") {
    const node = graph.nodes.find(({ id }) => id === selection.id);
    if (!node) return [];
    const linked = graph.edges.filter(
      ({ source, target }) => source === node.id || target === node.id,
    );
    return [
      {
        id: `api-node:${node.id}`,
        label: node.label,
        detail: [
          `${graph.byRepo ? "Repository" : "Folder"} in the API map (${node.detail}).`,
          `${linked.length} connection(s), ${node.internal.length} internal and ${node.unused.length} unused endpoint(s).`,
          list([...node.internal, ...node.unused]),
        ]
          .filter(Boolean)
          .join("\n"),
      },
    ];
  }
  if (selection?.kind === "edge") {
    const edge = graph.edges.find(({ id }) => id === selection.id);
    if (!edge) return [];
    const name = (id: string) =>
      graph.nodes.find((node) => node.id === id)?.label ?? id;
    return [
      {
        id: `api-edge:${edge.id}`,
        label: `${name(edge.source)} → ${name(edge.target)}`,
        detail: `API calls between ${name(edge.source)} and ${name(edge.target)} (${edge.status}):\n${list(edge.contracts)}`,
      },
    ];
  }
  return [];
}
