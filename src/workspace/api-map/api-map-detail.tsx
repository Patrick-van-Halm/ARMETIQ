import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { HoverCard } from "@/components/ui/hover-card";
import { displayPath } from "../../display-path";
import type { StackFileMember } from "../files/file-links";
import type { Contract, ContractStatus, Site } from "./api-map-model";
import { graphSourceLink, useOpenGraphSource } from "./graph-source-links";

const statusTone: Record<ContractStatus, string> = {
  linked: "bg-success",
  ambiguous: "bg-warning",
  "no-provider": "bg-warning",
  "no-consumer": "bg-muted-foreground",
};

const contractStatusLabel: Record<ContractStatus, string> = {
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

function statusDetail(contract: Contract) {
  const what = contract.kind === "tauri" ? "command" : "route";
  switch (contract.status) {
    case "linked":
      return contract.crossRepo
        ? "Provider and consumer are in different repositories."
        : "Provider and consumer are in the same repository.";
    case "ambiguous":
      return `More than one ${what} matches. Check which one callers reach.`;
    case "no-provider":
      return `No provider was found for this ${what} in this workspace. It may be an external service.`;
    case "no-consumer":
      return `No consumer was found for this ${what} in this workspace.`;
  }
}

function location(site: Site) {
  const root = displayPath(site.repo.path).replace(/[\\/]+$/, "");
  return `${root}/${site.file}:${site.line}`;
}

function SiteRow({
  site,
  members,
}: {
  site: Site;
  members: readonly StackFileMember[] | undefined;
}) {
  const [copied, setCopied] = useState(false);
  const { repo } = site;
  const href = graphSourceLink(repo, site.file, site.line, members);
  const openSource = useOpenGraphSource();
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
          {href ? (
            <button
              type="button"
              className="block max-w-full truncate rounded-sm font-mono text-xs text-primary underline-offset-2 hover:underline focus-visible:outline-ring"
              onClick={() => openSource(href)}
            >
              {site.file}:{site.line}
            </button>
          ) : (
            <p className="truncate font-mono text-xs">
              {site.file}:{site.line}
            </p>
          )}
        </HoverCard>
        <code className="block truncate font-mono text-[0.7rem] text-muted-foreground">
          {site.text.trim()}
        </code>
      </div>
      <HoverCard content={"Copy location"} align="end">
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
          className="relative"
        >
          {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        </Button>
      </HoverCard>
    </li>
  );
}

function Sites({
  title,
  sites,
  members,
}: {
  title: string;
  sites: Site[];
  members: readonly StackFileMember[] | undefined;
}) {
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
              members={members}
            />
          ))}
        </ul>
      ) : (
        <p className="py-2 text-sm text-muted-foreground">None found.</p>
      )}
    </section>
  );
}

export function SelectedApiDetails({
  contract,
  incomplete,
  members,
}: {
  contract: Contract;
  incomplete: boolean;
  members: readonly StackFileMember[] | undefined;
}) {
  return (
    <details open className="shrink-0 border-border border-t text-sm">
      <summary className="cursor-pointer px-3 py-2 focus-visible:outline-ring">
        API details
      </summary>
      <div className="max-h-44 overflow-auto">
        <ContractDetail
          contract={contract}
          incomplete={incomplete}
          members={members}
        />
      </div>
    </details>
  );
}

function ContractDetail({
  contract,
  incomplete,
  members,
}: {
  contract: Contract;
  incomplete: boolean;
  members: readonly StackFileMember[] | undefined;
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
          {contractStatusLabel[contract.status]}
          {incomplete ? " · Partial results" : ""}
        </p>
        <p className="text-sm text-muted-foreground">
          {statusDetail(contract)}
          {incomplete &&
            " Some sources were not scanned; additional matches may exist."}
        </p>
      </div>
      <Sites
        title={contract.kind === "tauri" ? "Rust command" : "Providers"}
        sites={contract.providers}
        members={members}
      />
      <Sites
        title={contract.kind === "tauri" ? "Callers" : "Consumers"}
        sites={contract.consumers}
        members={members}
      />
    </div>
  );
}
