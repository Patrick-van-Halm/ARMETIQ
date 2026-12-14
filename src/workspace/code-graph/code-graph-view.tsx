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
import { buildProjectFocusGraph } from "./project-focus-graph";
import { useCodeGraph } from "./use-code-graph";
import { useWorkspaceViewport } from "./use-workspace-viewport";
import {
  buildWorkspaceGraph,
  scopeWorkspaceGraph,
} from "./workspace-graph-model";
import { WorkspaceGraphToolbar } from "./workspace-graph-toolbar";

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
  const { query, scope, apiFilter, hideExternal, selectedIds } = settings;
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
  const overview = useMemo(
    () =>
      buildWorkspaceGraph(scans, contracts, { hideExternal, apiIncomplete }),
    [scans, contracts, hideExternal, apiIncomplete],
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
        ? buildProjectFocusGraph(overview, scans, focus, bounds)
        : undefined,
    [overview, scans, focus, bounds],
  );
  const graph = useMemo(
    () => (detail ? filterGraph(detail, filter) : overviewResult),
    [detail, overviewResult, filter],
  );

  const attachments = useMemo(() => {
    const ids = new Set(selectedIds);
    return graph.nodes
      .filter(({ id }) => ids.has(id))
      .map(({ id, label, detail }) => ({ id, label, detail }));
  }, [graph.nodes, selectedIds]);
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
      const match = /^(\d+):(.+)$/s.exec(id);
      const repo = match && scans[Number(match[1])];
      const href =
        repo && match?.[2] && graphSourceLink(repo, match[2], 1, stackMembers);
      openSource(href || undefined);
    }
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
            graph.nodes.length
          ) {
            event.preventDefault();
            camera.fit(graph.nodes);
            return;
          }
        }
        handleCardKeys(event, openNode);
      }}
    >
      <WorkspaceGraphToolbar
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
        showApiFilter={Boolean(focus) || scope === "api" || scope === "all"}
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
        hasGraph={graph.nodes.length > 0}
        onFit={() => camera.fit(graph.nodes)}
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
        {canShowGraph && (
          <CodeGraphCanvas
            graph={graph}
            onOpenNode={openNode}
            focusedProject={focus.slice(0, focus.indexOf(":") + 1)}
            selectedIds={selectedIds}
            onSelect={(ids) =>
              setSettings((current) => ({ ...current, selectedIds: ids }))
            }
            onMoveEnd={camera.onMoveEnd}
            onFocusItem={focusItem}
            initialViewport={initial.viewport}
            mentionFor={(node) => graphMentionToken(node, scans, workspaceRoot)}
            onMentionDrag={mentionDrag.start}
          />
        )}
        {mentionDrag.ghost}
        <GraphNotice
          loading={loading && !canShowGraph}
          empty={
            !loading && !graph.nodes.length && (filtered || !errors.length)
          }
          scope={scope}
          filtered={filtered}
          hideExternal={hideExternal}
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
