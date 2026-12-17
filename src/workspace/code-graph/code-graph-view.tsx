import { ReactFlowProvider } from "@xyflow/react";
import { type KeyboardEvent, useEffect, useMemo, useState } from "react";
import { SelectedApiDetails } from "../api-map/api-map-detail";
import { LiveStatus } from "../api-map/api-map-status";
import {
  graphSourceLink,
  useOpenGraphSource,
} from "../api-map/graph-source-links";
import { useApiMap } from "../api-map/use-api-map";
import type { StackFileMember } from "../files/file-links";
import { dropMention } from "../files/mention-drag";
import { CodeGraphCanvas } from "./code-graph-canvas";
import type { GraphContextItem } from "./graph-context";
import { exportGraphImage } from "./graph-export";
import { graphMentionToken, useGraphMentionDrag } from "./graph-mention";
import { filterGraph } from "./graph-paths";
import { GraphNotice, GraphScanError } from "./graph-scan-notices";
import {
  type CameraLocation,
  type GraphSettings,
  useGraphHistory,
  useInitialGraphLocation,
  useRememberGraphLocation,
} from "./graph-view-state";
import { WorkspaceMap } from "./map/workspace-map";
import { buildWorkspaceMap, mapSummaries } from "./map/workspace-map-model";
import { buildProjectFocusGraph } from "./project-focus-graph";
import { useCodeGraph } from "./use-code-graph";
import { useWorkspaceViewport } from "./use-workspace-viewport";
import {
  buildWorkspaceGraph,
  scopeWorkspaceGraph,
} from "./workspace-graph-model";
import { WorkspaceGraphToolbar } from "./workspace-graph-toolbar";
import {
  buildWorkspaceRelationships,
  readWorkspaceFiles,
} from "./workspace-relationships";

type Props = {
  workspaceRoot: string;
  stackMembers?: readonly StackFileMember[] | undefined;
  /** Changes when the selection was sent, so the graph clears it. */
  clearRequest: number;
  onSelectionChange: (items: GraphContextItem[]) => void;
  selected: GraphContextItem[];
};

/** Enter opens the focused card; M mentions a file or folder. */
function handleCardKeys(
  event: KeyboardEvent<HTMLElement>,
  open: (id: string) => void,
) {
  if (
    (event.key !== "Enter" && event.key.toLowerCase() !== "m") ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    !(event.target instanceof HTMLElement) ||
    !event.target.classList.contains("react-flow__node")
  )
    return;
  const card = event.target.querySelector<HTMLElement>(
    "[data-code-open], [data-code-mention]",
  );
  const { codeOpen, codeMention } = card?.dataset ?? {};
  const run =
    event.key === "Enter"
      ? codeOpen && (() => open(codeOpen))
      : codeMention && (() => dropMention([codeMention]));
  if (!run) return;
  event.preventDefault();
  event.stopPropagation();
  run();
}

function WorkspaceView({
  workspaceRoot,
  stackMembers,
  clearRequest,
  onSelectionChange,
  selected,
}: Props) {
  const { scans, error, scanning, refresh, lastComplete } =
    useCodeGraph(workspaceRoot);
  const api = useApiMap(workspaceRoot);
  const mentionDrag = useGraphMentionDrag();
  const openSource = useOpenGraphSource();
  const { key, initial } = useInitialGraphLocation(workspaceRoot);
  const [settings, setSettings] = useState<GraphSettings>(initial);
  const history = useGraphHistory();
  const { view, query, scope, apiFilter, hideExternal, selectedIds } = settings;
  const [fitRequest, setFitRequest] = useState(0);
  const [handledClear, setHandledClear] = useState(clearRequest);
  if (handledClear !== clearRequest) {
    setHandledClear(clearRequest);
    setSettings({ ...settings, selectedIds: [] });
  }

  const waitingForApis = api.repos === null && !api.error;
  const loading = scanning || waitingForApis || api.scanning;
  const canShowGraph = scans.length > 0 || api.repos !== null;
  const errors = [
    error,
    api.error,
    ...scans.map(({ error }) => error),
    ...(api.repos ?? []).map(({ error }) => error),
  ].filter((message): message is string => Boolean(message));
  const truncated =
    scans.some((repo) => repo.truncated) ||
    Boolean(api.repos?.some((repo) => repo.truncated));
  const apiIncomplete = Boolean(
    api.error || api.repos?.some(({ error, truncated }) => error || truncated),
  );
  const viableResults =
    scans.some(({ files, error }) => files.length > 0 || !error) ||
    Boolean(
      api.repos?.some(({ endpoints, error }) => endpoints.length > 0 || !error),
    );
  const contracts = useMemo(
    () =>
      apiFilter === "all"
        ? api.contracts
        : api.contracts.filter(({ status }) =>
            apiFilter === "unlinked"
              ? status === "no-consumer" || status === "no-provider"
              : status === apiFilter,
          ),
    [apiFilter, api.contracts],
  );
  const source = useMemo(() => readWorkspaceFiles(scans), [scans]);
  const relationships = useMemo(
    () =>
      buildWorkspaceRelationships(scans, contracts, source, {
        hideExternal,
        apiIncomplete,
      }),
    [scans, contracts, source, hideExternal, apiIncomplete],
  );
  const overview = useMemo(
    () => buildWorkspaceGraph(relationships),
    [relationships],
  );
  const projects = useMemo(
    () => overview.nodes.filter(({ kind }) => kind === "repository"),
    [overview],
  );
  const scoped = useMemo(
    () => scopeWorkspaceGraph(overview, scope),
    [overview, scope],
  );
  const filter = query.trim().toLowerCase();
  const overviewResult = useMemo(
    () => filterGraph(scoped, filter),
    [scoped, filter],
  );

  function capture(previous: CameraLocation) {
    history.record({ ...settings, ...previous });
    setSettings((current) => ({ ...current, query: "", selectedIds: [] }));
  }

  const camera = useWorkspaceViewport(
    projects,
    overviewResult.nodes,
    initial,
    capture,
  );
  const { focus, bounds, viewport } = camera;
  useRememberGraphLocation(key, { ...settings, focus, viewport });

  const detail = useMemo(
    () =>
      focus
        ? buildProjectFocusGraph(overview, scans, relationships, focus, bounds)
        : undefined,
    [overview, scans, relationships, focus, bounds],
  );
  const graph = useMemo(
    () => (detail ? filterGraph(detail, filter) : overviewResult),
    [detail, overviewResult, filter],
  );

  const map = useMemo(
    () =>
      view === "map" ? buildWorkspaceMap(relationships, filter) : undefined,
    [view, relationships, filter],
  );
  const mapMatches = useMemo(
    () =>
      new Set(
        map && filter
          ? map.filterNodes((_, { searchText }) => searchText.includes(filter))
          : [],
      ),
    [map, filter],
  );
  const mapMatch =
    mapMatches.size === 1 ? mapMatches.values().next().value : undefined;
  const visibleCount = map?.order ?? graph.nodes.length;

  const attachments = useMemo(() => {
    if (map)
      return selectedIds
        .filter((id) => map.hasNode(id))
        .map((id) => {
          const { label, detail } = map.getNodeAttributes(id);
          return { id, label, detail };
        });
    const ids = new Set(selectedIds);
    return graph.nodes
      .filter(({ id }) => ids.has(id))
      .map(({ id, label, detail }) => ({ id, label, detail }));
  }, [map, graph.nodes, selectedIds]);
  useEffect(() => {
    const unchanged =
      attachments.length === selected.length &&
      attachments.every(({ id, label, detail }, index) => {
        const previous = selected[index];
        return (
          previous?.id === id &&
          previous.label === label &&
          previous.detail === detail
        );
      });
    if (!unchanged) onSelectionChange(attachments);
  }, [attachments, selected, onSelectionChange]);

  const contract =
    attachments.length === 1
      ? contracts.find(({ id }) => `api:${id}` === attachments[0]?.id)
      : undefined;

  function navigateHistory(direction: "back" | "forward") {
    const location = history.go(direction, {
      ...settings,
      ...camera.snapshot(),
    });
    if (!location) return;
    const { focus, viewport, ...savedSettings } = location;
    setSettings(savedSettings);
    camera.restore({ focus, viewport });
  }

  function refreshGraph() {
    refresh();
    api.refresh();
  }

  function openNode(id: string) {
    const node = graph.nodes.find((node) => node.id === id);
    if (!node) return;
    if (node.kind === "repository") {
      if (camera.focus !== id) camera.showProject(node);
    } else if (node.kind === "folder") {
      camera.openFolder(id);
    } else if (node.kind === "file") {
      openFile(id);
    }
  }

  function openFile(id: string) {
    const match = /^(\d+):(.+)$/s.exec(id);
    const repo = match && scans[Number(match[1])];
    const href =
      repo && match?.[2] && graphSourceLink(repo, match[2], 1, stackMembers);
    openSource(href || undefined);
  }

  /** Return map items to the same destinations as their Cards counterparts. */
  function openMapNode(id: string) {
    const kind = map?.getNodeAttribute(id, "kind");
    if (!kind) return;
    if (kind === "file") return openFile(id);
    setSettings((current) => ({ ...current, view: "cards" }));
    if (kind === "folder") camera.openFolder(id);
    else if (id === mapSummaries.api || id === mapSummaries.package) {
      const nextScope = id === mapSummaries.api ? "api" : "package";
      camera.showOverview(
        scopeWorkspaceGraph(overview, nextScope).nodes,
        () => {
          setSettings((current) => ({ ...current, scope: nextScope }));
        },
      );
    } else focusItem(id);
  }

  function setView(next: typeof view) {
    setSettings((current) => ({ ...current, view: next }));
  }

  function fit() {
    if (map) setFitRequest((count) => count + 1);
    else camera.fit(graph.nodes);
  }

  function focusItem(id: string) {
    const node = overview.nodes.find((node) => node.id === id);
    if (!node) return;
    if (node.kind === "api" || node.kind === "package") {
      const kind = node.kind;
      const target = scopeWorkspaceGraph(overview, kind).nodes.find(
        (item) => item.id === id,
      );
      if (!target) return;
      camera.focusItem(target, () => {
        setSettings((current) => ({
          ...current,
          scope: kind,
          selectedIds: [id],
        }));
      });
    } else {
      camera.focusItem(node);
    }
  }

  const filtered =
    Boolean(filter) ||
    (apiFilter !== "all" && (scope === "api" || scope === "all"));
  return (
    <section
      aria-label="Code graph"
      className="flex h-full w-full min-h-0 min-w-0 flex-col"
      onKeyDownCapture={(event) => {
        if (
          event.target instanceof HTMLElement &&
          !event.target.closest(
            "input, textarea, select, [role=combobox], [contenteditable=true]",
          ) &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.shiftKey
        ) {
          if (
            event.altKey &&
            (event.key === "ArrowLeft" || event.key === "ArrowRight")
          ) {
            event.preventDefault();
            navigateHistory(event.key === "ArrowLeft" ? "back" : "forward");
            return;
          }
          if (
            !event.altKey &&
            event.key.toLowerCase() === "f" &&
            visibleCount > 0
          ) {
            event.preventDefault();
            fit();
            return;
          }
          if (!event.altKey && event.key.toLowerCase() === "v") {
            event.preventDefault();
            setView(view === "map" ? "cards" : "map");
            return;
          }
        }
        handleCardKeys(event, openNode);
      }}
    >
      <WorkspaceGraphToolbar
        view={view}
        onViewChange={setView}
        focus={focus}
        scope={scope}
        onScopeChange={(next) => {
          capture(camera.snapshot());
          setSettings((current) => ({ ...current, scope: next }));
          camera.fit(scopeWorkspaceGraph(overview, next).nodes);
        }}
        breadcrumbs={detail?.breadcrumbs ?? []}
        query={query}
        scanning={loading}
        truncated={truncated}
        status={
          <LiveStatus
            scanning={loading}
            partial={Boolean(errors.length || truncated)}
            codeComplete={lastComplete}
            apiComplete={api.lastComplete}
            freshness={api.freshness}
          />
        }
        onOverview={() => camera.showOverview(scoped.nodes)}
        onOpenFolder={camera.openFolder}
        onQueryChange={(next) => {
          setSettings((current) => ({ ...current, query: next }));
        }}
        onRefresh={refreshGraph}
        showApiFilter={
          Boolean(map) || Boolean(focus) || scope === "api" || scope === "all"
        }
        apiFilter={apiFilter}
        onApiFilterChange={(next) =>
          setSettings((current) => ({ ...current, apiFilter: next }))
        }
        hideExternal={hideExternal}
        onToggleExternal={() =>
          setSettings((current) => ({
            ...current,
            hideExternal: !current.hideExternal,
          }))
        }
        canGoBack={history.canGoBack}
        canGoForward={history.canGoForward}
        onBack={() => navigateHistory("back")}
        onForward={() => navigateHistory("forward")}
        hasGraph={visibleCount > 0}
        onOpenMatch={mapMatch ? () => openMapNode(mapMatch) : undefined}
        onFit={fit}
        onExport={() => exportGraphImage(graph, selectedIds)}
      />
      {errors.length > 0 && (
        <GraphScanError
          errors={errors}
          partial={viableResults}
          retry={refreshGraph}
          scanning={loading}
        />
      )}
      <div
        ref={camera.frame}
        className={`relative min-h-0 flex-1 transition-opacity duration-150 ease-out motion-reduce:transition-none ${camera.faded ? "opacity-0" : "opacity-100"}`}
        aria-busy={loading || camera.faded}
      >
        {canShowGraph && map && map.order > 0 && (
          <WorkspaceMap
            graph={map}
            selectedIds={selectedIds}
            matches={mapMatches}
            querying={Boolean(filter)}
            fitRequest={fitRequest}
            onSelect={(ids) =>
              setSettings((current) => ({ ...current, selectedIds: ids }))
            }
            onOpen={openMapNode}
          />
        )}
        {canShowGraph && !map && (
          <CodeGraphCanvas
            graph={graph}
            onOpenNode={openNode}
            focusedProject={focus.slice(0, focus.indexOf(":") + 1)}
            selectedIds={selectedIds}
            onSelect={(ids) =>
              setSettings((current) => ({ ...current, selectedIds: ids }))
            }
            onMoveEnd={(event, next) =>
              camera.onMoveEnd(event, next, graph.nodes)
            }
            onFocusItem={focusItem}
            initialViewport={initial.viewport}
            mentionFor={(node) => graphMentionToken(node, scans, workspaceRoot)}
            onMentionDrag={mentionDrag.start}
          />
        )}
        {mentionDrag.ghost}
        <GraphNotice
          loading={loading && !canShowGraph}
          empty={!loading && visibleCount === 0 && (filtered || !errors.length)}
          scope={scope}
          filtered={filtered}
          hideExternal={hideExternal}
          map={Boolean(map)}
        />
      </div>
      {contract && (
        <SelectedApiDetails
          key={contract.id}
          contract={contract}
          incomplete={apiIncomplete}
          members={stackMembers}
        />
      )}
    </section>
  );
}

export function CodeGraphView(props: Props) {
  return (
    <ReactFlowProvider key={props.workspaceRoot}>
      <WorkspaceView {...props} />
    </ReactFlowProvider>
  );
}
