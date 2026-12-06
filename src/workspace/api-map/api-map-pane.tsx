import { ArrowLeft, Search } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/inline-error";
import { Input } from "@/components/ui/input";
import type { GraphContextItem } from "../code-graph/graph-context";
import { apiContext } from "./api-map-context";
import { ContractDetail } from "./api-map-detail";
import { GraphCanvas, type GraphSelection } from "./api-map-graph-canvas";
import { type DetailView, GraphDetail } from "./api-map-graph-detail";
import { buildGraph } from "./api-map-graph-model";
import type { Contract } from "./api-map-model";
import { LiveStatus, RepoProblems } from "./api-map-status";
import { useApiMap } from "./use-api-map";

const filters = [
  { id: "all", label: "All", test: () => true },
  { id: "cross", label: "Cross-repo", test: (c: Contract) => c.crossRepo },
  {
    id: "attention",
    label: "Needs attention",
    test: (c: Contract) => c.status !== "linked",
  },
] as const;

type FilterId = (typeof filters)[number]["id"];

function Toolbar({
  query,
  onQuery,
  filter,
  onFilter,
  status,
}: {
  query: string;
  onQuery: (query: string) => void;
  filter: FilterId;
  onFilter: (filter: FilterId) => void;
  status: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
      <div className="relative min-w-40 flex-1">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          aria-label="Filter endpoints"
          placeholder="Filter by path or command"
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          className="pl-7"
        />
      </div>
      <fieldset className="flex gap-1">
        <legend className="sr-only">Show</legend>
        {filters.map(({ id, label }) => (
          <Button
            key={id}
            size="sm"
            variant={filter === id ? "secondary" : "ghost"}
            aria-pressed={filter === id}
            onClick={() => onFilter(id)}
          >
            {label}
          </Button>
        ))}
      </fieldset>
      <div className="ml-auto">{status}</div>
    </div>
  );
}

/** The Code Graph's API tab: repositories linked by calls, plus a searchable endpoint list. */
export function ApiMapView({
  stack,
  onSelectionChange,
}: {
  stack: boolean;
  onSelectionChange: (items: GraphContextItem[]) => void;
}) {
  const map = useApiMap();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<FilterId>("all");
  const needle = query.trim().toLowerCase();
  const contracts = useMemo(() => {
    const test = filters.find(({ id }) => id === filter)?.test ?? (() => true);
    return map.contracts.filter(
      (contract) =>
        test(contract) &&
        `${contract.method} ${contract.name}`.toLowerCase().includes(needle),
    );
  }, [map.contracts, filter, needle]);
  const graph = useMemo(
    () => buildGraph(map.repos ?? [], contracts),
    [map.repos, contracts],
  );
  const [selection, setSelection] = useState<GraphSelection>(null);
  const [view, setView] = useState<DetailView>("connections");
  const [contractId, setContractId] = useState<string | null>(null);
  const contract = map.contracts.find(({ id }) => id === contractId);
  useEffect(
    () => onSelectionChange(apiContext(graph, selection, contract)),
    [graph, selection, contract, onSelectionChange],
  );
  const repos = map.repos ?? [];
  const incomplete = repos.some(({ error }) => error);
  const scope = stack ? "this stack" : "this folder";
  const detailRef = useRef<HTMLElement>(null);
  // Activating a row replaces the list, so keep keyboard focus inside the detail panel.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the shown detail changes.
  useEffect(() => {
    if (document.activeElement === document.body) detailRef.current?.focus();
  }, [selection, contractId, view]);
  const select = (next: GraphSelection) => {
    setSelection(next);
    setContractId(null);
  };
  const search = (next: string) => {
    setQuery(next);
    if (next.trim()) setView("endpoints");
  };

  let body = null;
  if (!map.repos && map.error)
    body = (
      <InlineError
        message="Could not scan this workspace."
        detail={`${map.error} ARMETIQ retries every few seconds.`}
      />
    );
  else if (!map.repos)
    body = (
      <p role="status" className="text-sm text-muted-foreground">
        Scanning repositories for routes, HTTP calls and commands…
      </p>
    );
  else if (!map.contracts.length)
    body = (
      <p className="max-w-prose text-sm text-muted-foreground">
        No API routes or calls found in {scope}. ARMETIQ looks for fetch, axios,
        requests and httpx calls; Express, Hono, Gin and Go routes; FastAPI and
        Flask decorators; and Tauri commands.
      </p>
    );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {(incomplete || repos.some(({ truncated }) => truncated)) && (
        <div className="space-y-2 border-b border-border px-3 py-2">
          <RepoProblems repos={repos} />
        </div>
      )}
      {body ? (
        <div className="p-4">{body}</div>
      ) : (
        <>
          <Toolbar
            query={query}
            onQuery={search}
            filter={filter}
            onFilter={setFilter}
            status={
              <LiveStatus
                scanning={map.scanning}
                updatedAt={map.updatedAt}
                freshness={map.freshness}
              />
            }
          />
          <div className="min-h-40 flex-[3] border-b border-border">
            <GraphCanvas
              graph={graph}
              selection={selection}
              onSelect={select}
            />
          </div>
          <section
            ref={detailRef}
            tabIndex={-1}
            aria-label="API map details"
            className="min-h-0 flex-[2] overflow-y-auto pb-2 outline-none"
          >
            {contract ? (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  className="mx-1 mt-1"
                  onClick={() => setContractId(null)}
                >
                  <ArrowLeft aria-hidden="true" /> Back
                </Button>
                <ContractDetail
                  contract={contract}
                  scope={scope}
                  incomplete={incomplete}
                />
              </>
            ) : (
              <GraphDetail
                graph={graph}
                contracts={contracts}
                selection={selection}
                view={view}
                onView={setView}
                onSelect={select}
                onOpen={setContractId}
              />
            )}
          </section>
        </>
      )}
    </div>
  );
}
