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
import { ExtendingText } from "@/components/ui/extending-text";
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
import { type ApiFilter, apiFilters, type GraphView } from "./graph-view-state";
import { type GraphScope, graphScopes } from "./workspace-graph-model";

const filterPlaceholders: Record<GraphScope, string> = {
  repository: "Filter projects…",
  package: "Filter packages…",
  api: "Filter APIs…",
  all: "Filter projects, packages, and APIs…",
};

const graphViews: { id: GraphView; label: string }[] = [
  { id: "cards", label: "Cards" },
  { id: "map", label: "Map" },
];
// The map has its own camera; history, zoom buttons and SVG export belong to the cards.
const mapActions = new Set(["Fit graph", "Refresh graph"]);

export function WorkspaceGraphToolbar({
  view,
  onViewChange,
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
  onOpenMatch,
  onFit,
  onExport,
}: {
  view: GraphView;
  onViewChange: (view: GraphView) => void;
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
  onOpenMatch?: (() => void) | undefined;
  onFit: () => void;
  onExport: () => void;
}) {
  const { zoomIn, zoomOut } = useReactFlow();
  const externalId = useId();
  const apiStatusId = useId();
  const hint =
    view === "map"
      ? "Small dots show highly connected files. Double-click to open a file or explore a folder in Cards."
      : focus
        ? "Select cards to add them to your message, or drag a file or folder into the prompt."
        : scope === "repository"
          ? "Open a project to explore its files. Select cards to add them to your message."
          : "Hover or select cards to trace connected paths.";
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
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <fieldset
          aria-label="Graph layout"
          className="flex shrink-0 gap-0.5 rounded-md bg-muted p-0.5"
        >
          {graphViews.map(({ id, label }) => (
            <HoverCard
              key={id}
              content={
                <>
                  {label} view{" "}
                  <span className="font-normal text-muted-foreground">V</span>
                </>
              }
            >
              <Button
                size="sm"
                variant={view === id ? "secondary" : "ghost"}
                aria-pressed={view === id}
                aria-keyshortcuts="V"
                onClick={() => onViewChange(id)}
              >
                {label}
              </Button>
            </HoverCard>
          ))}
        </fieldset>
        {view === "map" ? null : focus ? (
          <nav
            aria-label="Graph location"
            className="flex min-w-0 max-w-full items-center gap-1 overflow-x-auto"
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
            className="flex min-w-0 shrink-0 gap-1"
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
        {/* Zero basis: the hint fills spare space and never pushes the status to a new line. */}
        <p className="min-w-0 flex-1 basis-0 text-xs text-muted-foreground">
          <ExtendingText>{hint}</ExtendingText>
        </p>
        <div className="min-w-0 max-w-full">{status}</div>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="relative min-w-36 max-w-md grow basis-48">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            aria-label="Filter graph"
            aria-description={
              view === "map"
                ? "Press Enter to open a single result."
                : undefined
            }
            onKeyDown={(event) => {
              if (event.key === "Enter" && onOpenMatch) {
                event.preventDefault();
                onOpenMatch();
              }
            }}
            placeholder={
              view === "map"
                ? "Find folders, projects, packages, or APIs…"
                : focus
                  ? "Filter project files…"
                  : filterPlaceholders[scope]
            }
            className="h-8 pl-8 text-xs"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
          />
        </div>
        <div className="flex items-center gap-2">
          <Switch
            id={externalId}
            checked={!hideExternal}
            onCheckedChange={onToggleExternal}
          />
          <Label htmlFor={externalId} className="text-xs">
            External dependencies
          </Label>
        </div>
        {showApiFilter && (
          <div className="flex items-center gap-2">
            <Label htmlFor={apiStatusId} className="sr-only">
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
        <div className="ml-auto flex flex-wrap items-center gap-0.5">
          {actions
            .filter(({ label }) => view === "cards" || mapActions.has(label))
            .map(({ label, icon: Icon, run, disabled, shortcut }) => (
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
      {truncated && (
        <p role="status" className="text-xs text-muted-foreground">
          Partial results: the scan limit was reached.
        </p>
      )}
    </div>
  );
}
