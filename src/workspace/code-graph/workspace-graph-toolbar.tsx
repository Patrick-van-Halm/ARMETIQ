import { ChevronRight, RefreshCw, Search } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function WorkspaceGraphToolbar({
  focus,
  breadcrumbs,
  query,
  scanning,
  truncated,
  status,
  onOverview,
  onOpenFolder,
  onQueryChange,
  onRefresh,
}: {
  focus: string;
  breadcrumbs: { id: string; label: string }[];
  query: string;
  scanning: boolean;
  truncated: boolean;
  status: ReactNode;
  onOverview: () => void;
  onOpenFolder: (id: string) => void;
  onQueryChange: (value: string) => void;
  onRefresh: () => void;
}) {
  return (
    <div className="shrink-0 space-y-2 border-border border-b px-3 py-2">
      <nav
        aria-label="Graph location"
        className="flex items-center gap-1 overflow-x-auto"
      >
        <Button size="sm" variant="ghost" onClick={onOverview}>
          Overview
        </Button>
        {breadcrumbs
          .filter(({ id }) => id)
          .map(({ id, label }) => (
            <div key={id} className="flex shrink-0 items-center gap-1">
              <ChevronRight
                className="size-3 text-muted-foreground"
                aria-hidden="true"
              />
              {id === focus ? (
                <span
                  aria-current="location"
                  className="px-2 text-xs font-medium"
                >
                  {label}
                </span>
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => onOpenFolder(id)}
                >
                  {label}
                </Button>
              )}
            </div>
          ))}
      </nav>
      <div className="flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            aria-label="Filter graph"
            placeholder={
              focus
                ? "Filter project files…"
                : "Filter projects, packages, and APIs…"
            }
            className="h-8 pl-8 text-xs"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
          />
        </div>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Refresh graph"
          title="Refresh graph"
          disabled={scanning}
          onClick={onRefresh}
        >
          <RefreshCw aria-hidden="true" />
        </Button>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-1 text-xs text-muted-foreground">
        <p>
          {focus
            ? "Zoom out to see the workspace. Lines at the edge connect beyond this project."
            : "Zoom into a project to see its files, or select a node to ask about it."}
        </p>
        {status}
      </div>
      {truncated && (
        <p role="status" className="text-xs text-muted-foreground">
          Some files or APIs were not scanned.
        </p>
      )}
    </div>
  );
}
