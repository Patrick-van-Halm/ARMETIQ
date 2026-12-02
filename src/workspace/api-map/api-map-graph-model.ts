import type { Contract, ContractStatus, Repo, Site } from "./api-map-model";

const unresolvedPrefix = "unresolved:";

/** Nodes for calls that no scanned route serves, one per destination. */
export const isUnresolved = (id: string) => id.startsWith(unresolvedPrefix);

/** Where a call with no matching route is sent. */
function destination({ origin }: Site) {
  const id = `${unresolvedPrefix}${origin ?? ""}`;
  if (!origin)
    return { id, label: "Same origin", detail: "relative URL, no route found" };
  if (/^\$?\{/.test(origin))
    return {
      id,
      label: origin.replace(/\$?\{([^}]*)\}/g, "$1"),
      detail: "base URL set in code",
    };
  return { id, label: origin, detail: "host outside the scanned code" };
}

export type GraphNode = {
  id: string;
  label: string;
  detail: string;
  /** Contracts whose provider and consumer both sit in this node. */
  internal: Contract[];
  /** Contracts this node provides that nothing calls. */
  unused: Contract[];
  column: number;
  row: number;
};

export type GraphEdge = {
  id: string;
  source: string;
  target: string;
  contracts: Contract[];
  status: ContractStatus;
};

export type Graph = {
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** Nodes are repositories; otherwise top-level folders of one repository. */
  byRepo: boolean;
};

const severity: Record<ContractStatus, number> = {
  linked: 0,
  "no-consumer": 1,
  ambiguous: 2,
  "no-provider": 3,
};

function folder(file: string) {
  const [first, ...rest] = file.split("/");
  return first && rest.length ? first : "(root)";
}

/** Assigns each node a column so calls flow left to right; ranks stay below the node count so cycles stop. */
function columns(ids: string[], edges: GraphEdge[]) {
  const rank = new Map(ids.map((id) => [id, 0]));
  for (let pass = 0; pass < ids.length; pass++) {
    let changed = false;
    for (const { source, target } of edges) {
      const next = (rank.get(source) ?? 0) + 1;
      if (
        !isUnresolved(target) &&
        next < ids.length &&
        next > (rank.get(target) ?? 0)
      ) {
        rank.set(target, next);
        changed = true;
      }
    }
    if (!changed) break;
  }
  const last =
    Math.max(
      0,
      ...ids.filter((id) => !isUnresolved(id)).map((id) => rank.get(id) ?? 0),
    ) + 1;
  for (const id of ids) if (isUnresolved(id)) rank.set(id, last);
  return rank;
}

/** Turns API map contracts into a graph of repositories (or folders) linked by calls. */
export function buildGraph(repos: Repo[], contracts: Contract[]): Graph {
  const byRepo = repos.length > 1;
  const key = (site: Site) => (byRepo ? site.repo.id : folder(site.file));
  const nodes = new Map<string, Omit<GraphNode, "column" | "row">>();
  const node = (id: string, label: string, detail: string) => {
    const existing = nodes.get(id);
    if (existing) return existing;
    const created = { id, label, detail, internal: [], unused: [] };
    nodes.set(id, created);
    return created;
  };
  for (const repo of repos) if (byRepo) node(repo.id, repo.label, repo.target);
  const edges = new Map<string, GraphEdge>();
  const link = (source: string, target: string, contract: Contract) => {
    const id = `${source}->${target}`;
    const edge = edges.get(id) ?? {
      id,
      source,
      target,
      contracts: [],
      status: "linked",
    };
    if (!edge.contracts.includes(contract)) edge.contracts.push(contract);
    if (severity[contract.status] > severity[edge.status])
      edge.status = contract.status;
    edges.set(id, edge);
  };
  const ensure = (site: Site) =>
    node(
      key(site),
      byRepo ? site.repo.label : folder(site.file),
      byRepo ? site.repo.target : "folder",
    ).id;

  for (const contract of contracts) {
    const providers = [...new Set(contract.providers.map(ensure))];
    const consumers = [...new Set(contract.consumers.map(ensure))];
    if (!consumers.length) {
      for (const id of providers) nodes.get(id)?.unused.push(contract);
      continue;
    }
    if (!providers.length) {
      for (const site of contract.consumers) {
        const { id, label, detail } = destination(site);
        node(id, label, detail);
        link(ensure(site), id, contract);
      }
      continue;
    }
    for (const source of consumers)
      for (const target of providers) {
        if (source === target) nodes.get(source)?.internal.push(contract);
        else link(source, target, contract);
      }
  }

  const edgeList = [...edges.values()].sort((a, b) => a.id.localeCompare(b.id));
  const rank = columns([...nodes.keys()], edgeList);
  const rows = new Map<number, number>();
  const nodeList = [...nodes.values()]
    .sort(
      (a, b) =>
        Number(isUnresolved(a.id)) - Number(isUnresolved(b.id)) ||
        a.label.localeCompare(b.label),
    )
    .map((entry) => {
      const column = rank.get(entry.id) ?? 0;
      const row = rows.get(column) ?? 0;
      rows.set(column, row + 1);
      return { ...entry, column, row };
    });
  return { nodes: nodeList, edges: edgeList, byRepo };
}
