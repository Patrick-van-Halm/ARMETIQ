import { ArrowRight } from "lucide-react";
import { type KeyboardEvent, useState } from "react";
import { ContractBadge, statusLabel, statusTone } from "./api-map-detail";
import type { GraphSelection } from "./api-map-graph-canvas";
import type { Graph, GraphEdge } from "./api-map-graph-model";
import type { Contract } from "./api-map-model";

const rowClass =
  "flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset";

function repoCount(contract: Contract) {
  return new Set(
    [...contract.providers, ...contract.consumers].map(({ repo }) => repo.id),
  ).size;
}

/** Endpoints as one tab stop; arrow keys move between rows and Enter opens one. */
export function EndpointList({
  title,
  contracts,
  onOpen,
}: {
  title?: string;
  contracts: Contract[];
  onOpen: (id: string) => void;
}) {
  const [active, setActive] = useState(0);
  if (!contracts.length) return null;
  const current = Math.min(active, contracts.length - 1);
  const move = (event: KeyboardEvent<HTMLButtonElement>) => {
    const step =
      event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = Math.max(0, Math.min(contracts.length - 1, current + step));
    setActive(next);
    event.currentTarget
      .closest("ul")
      ?.querySelectorAll<HTMLElement>("button")
      [next]?.focus();
  };
  return (
    <section>
      {title && (
        <h4 className="px-3 pt-3 pb-1 text-xs font-semibold text-muted-foreground">
          {title} ({contracts.length})
        </h4>
      )}
      <ul aria-label={title ?? "Endpoints"}>
        {contracts.map((contract, index) => (
          <li key={contract.id}>
            <button
              type="button"
              tabIndex={index === current ? 0 : -1}
              className={rowClass}
              onClick={() => onOpen(contract.id)}
              onFocus={() => setActive(index)}
              onKeyDown={move}
            >
              <ContractBadge contract={contract} />
              <span className="min-w-0 flex-1 truncate font-mono text-xs">
                {contract.name}
              </span>
              {repoCount(contract) > 1 && (
                <span className="shrink-0 text-[0.7rem] text-muted-foreground">
                  {repoCount(contract)} repos
                </span>
              )}
              <span
                title={statusLabel[contract.status]}
                className={`size-1.5 shrink-0 rounded-full ${statusTone[contract.status]}`}
              />
              <span className="sr-only">{statusLabel[contract.status]}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Connections between graph nodes, as an accessible alternative to the arrows. */
export function EdgeList({
  graph,
  edges,
  onSelect,
}: {
  graph: Graph;
  edges: GraphEdge[];
  onSelect: (selection: GraphSelection) => void;
}) {
  const label = (id: string) =>
    graph.nodes.find((node) => node.id === id)?.label ?? id;
  return (
    <ul>
      {edges.map((edge) => (
        <li key={edge.id}>
          <button
            type="button"
            className={rowClass}
            onClick={() => onSelect({ kind: "edge", id: edge.id })}
          >
            <span
              aria-hidden="true"
              className={`size-1.5 shrink-0 rounded-full ${statusTone[edge.status]}`}
            />
            <span className="min-w-0 truncate">{label(edge.source)}</span>
            <ArrowRight
              aria-label="calls"
              className="size-3.5 shrink-0 text-muted-foreground"
            />
            <span className="min-w-0 flex-1 truncate">
              {label(edge.target)}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {edge.contracts.length}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
