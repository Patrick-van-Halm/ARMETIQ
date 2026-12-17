import { type Endpoint, type Hit, parseHits } from "./api-map-parse";

export type RepoScan = {
  label: string;
  target: string;
  path: string;
  hits: Hit[];
  truncated: boolean;
  error: string | null;
};

export type Repo = Omit<RepoScan, "hits"> & {
  id: string;
  endpoints: Endpoint[];
  /** The scan failed; endpoints are the last ones found. */
  stale: boolean;
};

export type Site = Endpoint & { repo: Repo };

export type ContractStatus =
  | "linked"
  | "ambiguous"
  | "no-provider"
  | "no-consumer";

export type Contract = {
  id: string;
  kind: Endpoint["kind"];
  method: string;
  name: string;
  providers: Site[];
  consumers: Site[];
  status: ContractStatus;
  crossRepo: boolean;
};

const repoId = ({ target, path }: RepoScan) => JSON.stringify([target, path]);

/** Applies a scan, keeping a repo's last endpoints when it cannot be reached. */
export function mergeScans(previous: Repo[], scans: RepoScan[]): Repo[] {
  return scans.map((scan) => {
    const id = repoId(scan);
    const { hits, ...rest } = scan;
    const last = previous.find((repo) => repo.id === id);
    if (scan.error && last?.endpoints.length)
      return { ...last, error: scan.error, stale: true };
    return { ...rest, id, endpoints: parseHits(hits), stale: false };
  });
}

function status(providers: Site[], consumers: Site[]): ContractStatus {
  if (!providers.length) return "no-provider";
  if (!consumers.length) return "no-consumer";
  return providers.length > 1 ? "ambiguous" : "linked";
}

function emptyContract(id: string, { kind, method, name }: Endpoint): Contract {
  return {
    id,
    kind,
    method,
    name,
    providers: [],
    consumers: [],
    status: "linked",
    crossRepo: false,
  };
}

/** Groups endpoints into contracts and matches providers with consumers. */
export function buildContracts(repos: Repo[]): Contract[] {
  const groups = new Map<string, Contract>();
  const anyMethod: Site[] = [];
  for (const repo of repos) {
    for (const endpoint of repo.endpoints) {
      const site = { ...endpoint, repo };
      if (site.role === "provider" && site.method === "ANY") {
        anyMethod.push(site);
        continue;
      }
      const id = `${site.kind} ${site.method} ${site.name}`;
      const group = groups.get(id) ?? emptyContract(id, site);
      group[site.role === "provider" ? "providers" : "consumers"].push(site);
      groups.set(id, group);
    }
  }
  // A route registered for every method serves each method on its path.
  for (const site of anyMethod) {
    const matches = [...groups.values()].filter(
      ({ kind, name }) => kind === "http" && name === site.name,
    );
    if (!matches.length) {
      const id = `http ANY ${site.name}`;
      const group = emptyContract(id, site);
      groups.set(id, group);
      matches.push(group);
    }
    for (const group of matches) group.providers.push(site);
  }
  for (const group of groups.values()) {
    if (
      group.kind !== "http" ||
      group.providers.length ||
      group.name.startsWith("/api/")
    )
      continue;
    const path = `/api${group.name}`;
    const candidate =
      groups.get(`http ${group.method} ${path}`) ??
      groups.get(`http ANY ${path}`);
    if (candidate?.providers.length !== 1) continue;
    for (const site of group.consumers) {
      if (site.baseMayIncludeApi) candidate.consumers.push(site);
    }
    group.consumers = group.consumers.filter((site) => !site.baseMayIncludeApi);
    if (!group.consumers.length) groups.delete(group.id);
  }
  return [...groups.values()]
    .map((group) => {
      const sites = [...group.providers, ...group.consumers];
      return {
        ...group,
        status: status(group.providers, group.consumers),
        crossRepo: new Set(sites.map(({ repo }) => repo.id)).size > 1,
      };
    })
    .sort(
      (a, b) =>
        a.kind.localeCompare(b.kind) ||
        a.name.localeCompare(b.name) ||
        a.method.localeCompare(b.method),
    );
}
