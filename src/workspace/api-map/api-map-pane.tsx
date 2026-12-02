import { ArrowLeft, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/inline-error";
import { Input } from "@/components/ui/input";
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
}: {
  query: string;
  onQuery: (query: string) => void;
  filter: FilterId;
  onFilter: (filter: FilterId) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  // Opening the pane is a request to find an endpoint, as the API map dialog did.
  useEffect(() => input.current?.focus(), []);
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
      <div className="relative min-w-40 flex-1">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          ref={input}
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
    </div>
  );
}

/** Side pane with the API map: repositories linked by calls, plus a searchable endpoint list. */
export function ApiMapPane({
  stack,
  onClose,
}: {
  stack: boolean;
  onClose: () => void;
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
    <aside
      aria-label="API map"
      className="flex min-h-0 w-full flex-col border-border lg:w-[min(40rem,50%)] lg:shrink-0 lg:border-l"
    >
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3">
        <h2 className="text-sm font-semibold">API map</h2>
        <div className="ml-auto">
          <LiveStatus
            scanning={map.scanning}
            updatedAt={map.updatedAt}
            freshness={map.freshness}
          />
        </div>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Close API map"
          title="Close (Ctrl+G)"
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </Button>
      </div>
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
    </aside>
  );
}
