import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { HoverCard } from "@/components/ui/hover-card";
import { RevealLabel } from "@/components/ui/reveal-label";
import { displayPath } from "../../display-path";
import type { Contract, ContractStatus, Site } from "./api-map-model";

const statusTone: Record<ContractStatus, string> = {
  linked: "bg-success",
  ambiguous: "bg-warning",
  "no-provider": "bg-warning",
  "no-consumer": "bg-muted-foreground",
};

const statusLabel: Record<ContractStatus, string> = {
  linked: "Linked",
  ambiguous: "Multiple providers",
  "no-provider": "No provider found",
  "no-consumer": "No consumer found",
};

function ContractBadge({ contract }: { contract: Contract }) {
  return (
    <span className="w-14 shrink-0 rounded border border-border px-1 py-0.5 text-center font-mono text-[0.65rem] text-muted-foreground uppercase">
      {contract.kind === "tauri" ? "Tauri" : contract.method}
    </span>
  );
}

function statusDetail(contract: Contract, scope: string, incomplete: boolean) {
  const what = contract.kind === "tauri" ? "command" : "route";
  const caveat = incomplete
    ? " Some repositories could not be scanned, so it may be there."
    : "";
  switch (contract.status) {
    case "linked":
      return contract.crossRepo
        ? "Provider and consumer are in different repositories."
        : "Provider and consumer are in the same repository.";
    case "ambiguous":
      return `More than one ${what} matches. Check which one callers reach.`;
    case "no-provider":
      return `Nothing in ${scope} provides this ${what}. It may be an external service.${caveat}`;
    case "no-consumer":
      return `Nothing in ${scope} calls this ${what}.${caveat}`;
  }
}

function location(site: Site) {
  const root = displayPath(site.repo.path).replace(/[\\/]+$/, "");
  return `${root}/${site.file}:${site.line}`;
}

function SiteRow({ site }: { site: Site }) {
  const [copied, setCopied] = useState(false);
  const { repo } = site;
  return (
    <li className="flex items-start gap-2 py-2">
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="truncate text-xs text-muted-foreground">
          <span className="font-medium text-foreground">{repo.label}</span> ·{" "}
          {repo.target}
          {repo.stale && " · last known"}
          {site.origin && ` · calls ${site.origin}`}
        </p>
        <HoverCard content={location(site)}>
          <p className="truncate font-mono text-xs">
            {site.file}:{site.line}
          </p>
        </HoverCard>
        <code className="block truncate font-mono text-[0.7rem] text-muted-foreground">
          {site.text.trim()}
        </code>
      </div>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`Copy location ${site.file}:${site.line}`}
        onClick={() => {
          navigator.clipboard.writeText(location(site)).then(
            () => setCopied(true),
            () => setCopied(false),
          );
        }}
        onBlur={() => setCopied(false)}
        className="group/reveal relative hover:z-10 focus-visible:z-10"
      >
        <RevealLabel className="pr-9">Copy location</RevealLabel>
        {copied ? (
          <Check aria-hidden="true" className="relative" />
        ) : (
          <Copy aria-hidden="true" className="relative" />
        )}
      </Button>
    </li>
  );
}

function Sites({ title, sites }: { title: string; sites: Site[] }) {
  return (
    <section className="space-y-1">
      <h4 className="text-xs font-semibold text-muted-foreground">
        {title} ({sites.length})
      </h4>
      {sites.length ? (
        <ul className="divide-y divide-border">
          {sites.map((site) => (
            <SiteRow
              key={`${site.repo.id}:${site.file}:${site.line}`}
              site={site}
            />
          ))}
        </ul>
      ) : (
        <p className="py-2 text-sm text-muted-foreground">None found.</p>
      )}
    </section>
  );
}

export function ContractDetail({
  contract,
  scope,
  incomplete,
}: {
  contract: Contract;
  scope: string;
  incomplete: boolean;
}) {
  return (
    <div className="space-y-4 p-4">
      <div className="space-y-1">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <ContractBadge contract={contract} />
          <span className="min-w-0 break-all font-mono">{contract.name}</span>
        </h3>
        <p className="flex items-center gap-1.5 text-sm">
          <span
            aria-hidden="true"
            className={`size-1.5 shrink-0 rounded-full ${statusTone[contract.status]}`}
          />
          {statusLabel[contract.status]}
        </p>
        <p className="text-sm text-muted-foreground">
          {statusDetail(contract, scope, incomplete)}
        </p>
      </div>
      <Sites
        title={contract.kind === "tauri" ? "Rust command" : "Providers"}
        sites={contract.providers}
      />
      <Sites
        title={contract.kind === "tauri" ? "Callers" : "Consumers"}
        sites={contract.consumers}
      />
    </div>
  );
}
