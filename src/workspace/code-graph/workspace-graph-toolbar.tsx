import { useReactFlow } from "@xyflow/react";
import {
  ArrowLeft,
  ArrowRight,
  ChevronRight,
  Download,
  Maximize,
  Minus,
  Plus,
  RefreshCw,
  Search,
} from "lucide-react";
import { type ReactNode, useId } from "react";
import { Button } from "@/components/ui/button";
import { HoverCard } from "@/components/ui/hover-card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { type ApiFilter, apiFilters } from "./graph-view-state";
import { type GraphScope, graphScopes } from "./workspace-graph-model";

const filterPlaceholders: Record<GraphScope, string> = {
  repository: "Filter projects…",
  package: "Filter packages…",
  api: "Filter APIs…",
  all: "Filter projects, packages, and APIs…",
};

export function WorkspaceGraphToolbar({
  focus,
  scope,
  onScopeChange,
  breadcrumbs,
  query,
  scanning,
  truncated,
  status,
  onOverview,
  onOpenFolder,
  onQueryChange,
  onRefresh,
  showApiFilter,
  apiFilter,
  onApiFilterChange,
  hideExternal,
  onToggleExternal,
  canGoBack,
  canGoForward,
  onBack,
  onForward,
  hasGraph,
  onFit,
  onExport,
}: {
  focus: string;
  scope: GraphScope;
  onScopeChange: (scope: GraphScope) => void;
  breadcrumbs: { id: string; label: string }[];
  query: string;
  scanning: boolean;
  truncated: boolean;
  status: ReactNode;
  onOverview: () => void;
  onOpenFolder: (id: string) => void;
  onQueryChange: (value: string) => void;
  onRefresh: () => void;
  showApiFilter: boolean;
  apiFilter: ApiFilter;
  onApiFilterChange: (value: ApiFilter) => void;
  hideExternal: boolean;
  onToggleExternal: () => void;
  canGoBack: boolean;
  canGoForward: boolean;
  onBack: () => void;
  onForward: () => void;
  hasGraph: boolean;
  onFit: () => void;
  onExport: () => void;
}) {
  const { zoomIn, zoomOut } = useReactFlow();
  const externalId = useId();
  const apiStatusId = useId();
  const actions = [
    {
      label: "Back",
      icon: ArrowLeft,
      run: onBack,
      disabled: !canGoBack,
      shortcut: "Alt+ArrowLeft",
    },
    {
      label: "Forward",
      icon: ArrowRight,
      run: onForward,
      disabled: !canGoForward,
      shortcut: "Alt+ArrowRight",
    },
    {
      label: "Zoom in",
      icon: Plus,
      run: () => void zoomIn(),
      disabled: !hasGraph,
    },
    {
      label: "Zoom out",
      icon: Minus,
      run: () => void zoomOut(),
      disabled: !hasGraph,
    },
    {
      label: "Fit graph",
      icon: Maximize,
      run: onFit,
      disabled: !hasGraph,
      shortcut: "F",
    },
    {
      label: "Export graph as SVG",
      icon: Download,
      run: onExport,
      disabled: !hasGraph,
    },
    {
      label: "Refresh graph",
      icon: RefreshCw,
      run: onRefresh,
      disabled: scanning,
    },
  ];
  return (
    <div className="shrink-0 space-y-2 border-border border-b px-3 py-2">
      {focus ? (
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
      ) : (
        <fieldset
          aria-label="Graph view"
          className="flex min-w-0 flex-wrap gap-1"
        >
          {graphScopes.map(({ id, label }) => (
            <Button
              key={id}
              size="sm"
              variant={scope === id ? "secondary" : "ghost"}
              aria-pressed={scope === id}
              onClick={() => {
                if (scope === id) onFit();
                else onScopeChange(id);
              }}
            >
              {label}
            </Button>
          ))}
        </fieldset>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-36 flex-1">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            aria-label="Filter graph"
            placeholder={
              focus ? "Filter project files…" : filterPlaceholders[scope]
            }
            className="h-8 pl-8 text-xs"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
          />
        </div>
        <div className="flex flex-wrap items-center gap-0.5">
          {actions.map(({ label, icon: Icon, run, disabled, shortcut }) => (
            <HoverCard
              key={label}
              content={
                <>
                  {label}
                  {shortcut && (
                    <>
                      {" "}
                      <span className="font-normal text-muted-foreground">
                        {shortcut.replace("Arrow", "")}
                      </span>
                    </>
                  )}
                </>
              }
              align="end"
            >
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={label}
                aria-keyshortcuts={shortcut}
                className="relative"
                disabled={disabled}
                onClick={run}
              >
                <Icon aria-hidden="true" />
              </Button>
            </HoverCard>
          ))}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex items-center gap-2">
          <Switch
            id={externalId}
            checked={hideExternal}
            onCheckedChange={onToggleExternal}
          />
          <Label htmlFor={externalId} className="text-xs">
            Hide external dependencies
          </Label>
        </div>
        {showApiFilter && (
          <div className="flex items-center gap-2">
            <Label htmlFor={apiStatusId} className="text-xs">
              API status
            </Label>
            <Select
              value={apiFilter}
              onValueChange={(value) => {
                const next = apiFilters.find(([id]) => id === value)?.[0];
                if (next) onApiFilterChange(next);
              }}
            >
              <SelectTrigger id={apiStatusId} size="sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {apiFilters.map(([id, label]) => (
                  <SelectItem key={id} value={id}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-1 text-xs text-muted-foreground">
        <p>
          {focus
            ? "Select cards to add them to your message, or drag a file or folder into the prompt."
            : scope === "repository"
              ? "Open a project to explore its files. Select cards to add them to your message."
              : "Hover or select cards to trace connected paths."}
        </p>
        {status}
      </div>
      {truncated && (
        <p role="status" className="text-xs text-muted-foreground">
          Partial results: the scan limit was reached.
        </p>
      )}
    </div>
  );
}
