import {
  Background,
  type BuiltInEdge,
  type Connection,
  Controls,
  type Edge,
  Handle,
  MarkerType,
  type Node,
  type NodeProps,
  Position,
  ReactFlow,
  useReactFlow,
  useViewportStore,
  type XYPosition,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { type ReactNode, useEffect, useState } from "react";
import type { AgentRoute } from "../../engine/pi-workspace-state";
import { canSetRouteNext } from "./agent-flow";

type Step = Node<
  {
    content: ReactNode;
    agent: boolean;
    validator: boolean;
    canSend: boolean;
    hasInput: boolean;
    hasApprovalHandoff: boolean;
  },
  "step"
>;

const port = {
  width: 12,
  height: 12,
  background: "var(--background)",
  border: "2px solid var(--primary)",
};

function StepNode({ id, data }: NodeProps<Step>) {
  return (
    <>
      {id !== "input" && (
        <Handle
          type="target"
          position={Position.Left}
          style={{ ...port, visibility: data.hasInput ? "visible" : "hidden" }}
          isConnectable={data.validator}
          isConnectableStart={false}
        />
      )}
      {data.content}
      {data.agent && (
        <Handle
          id="handoff"
          type="target"
          position={Position.Right}
          style={{ ...port, top: "78%" }}
          isConnectableStart={false}
        />
      )}
      {id !== "output" && (
        <Handle
          type="source"
          position={Position.Right}
          style={port}
          isConnectable={data.canSend}
          isConnectableEnd={false}
        />
      )}
      {data.validator && (
        <Handle
          id="approval"
          type="source"
          position={Position.Left}
          style={{
            ...port,
            top: "78%",
            visibility: data.hasApprovalHandoff ? "visible" : "hidden",
          }}
          isConnectable={false}
        />
      )}
    </>
  );
}

const nodeTypes = { step: StepNode };
const fitOptions = {
  padding: { x: "16px", top: "16px", bottom: "48px" },
  maxZoom: 1,
} as const;

function CanvasControls() {
  const width = useViewportStore((state) => state.width);
  const height = useViewportStore((state) => state.height);
  const { fitView } = useReactFlow();
  useEffect(() => {
    if (width && height) void fitView(fitOptions);
  }, [width, height, fitView]);
  return (
    <Controls
      showInteractive={false}
      fitViewOptions={fitOptions}
      orientation="horizontal"
    />
  );
}

const edgeOptions = {
  style: { stroke: "var(--primary)", strokeWidth: 1.6 },
  markerEnd: { type: MarkerType.ArrowClosed, color: "var(--primary)" },
};

const edgeLabel = {
  labelStyle: { fill: "var(--foreground)" },
  labelBgStyle: { fill: "var(--card)" },
};

export function AgentFlowCanvas({
  routes,
  validators,
  input,
  output,
  renderStep,
  onLink,
  onSetNext,
  nameOf,
  disabled,
}: {
  routes: AgentRoute[];
  validators: string[];
  input: ReactNode;
  output: ReactNode;
  renderStep: (key: string, agentNumber?: number) => ReactNode;
  onLink: (agent: string, validator: string) => void;
  onSetNext: (agent: string, next: string) => void;
  nameOf: (key: string) => string;
  disabled: boolean;
}) {
  const [positions, setPositions] = useState<Record<string, XYPosition>>({});
  const nodes: Step[] = [];
  const edges: Edge[] = [];
  const rowHeight = 160;
  const middle = (Math.max(0, routes.length - 1) * rowHeight) / 2;
  const agents = new Map(routes.map((route) => [route.agent, route]));
  const destinations = new Set(routes.map(({ next }) => next));
  const approvalSources = new Set<string>();
  const validatorRows = new Map<string, number>();
  const validatorOwners = new Map<string, string[]>();
  const approvals = new Map<
    string,
    {
      source: string;
      target: string;
      owners: { agent: string; number: number }[];
    }
  >();
  // Keep the lane straight to the output clear for agents without validators.
  routes.forEach((route, row) => {
    const first = route.validators.find((key) => !validatorRows.has(key));
    if (first) validatorRows.set(first, row);
    for (const key of route.validators) {
      const owners = validatorOwners.get(key);
      if (owners) owners.push(route.agent);
      else validatorOwners.set(key, [route.agent]);
    }
  });
  let extra = routes.length;
  for (const key of validators) {
    if (!validatorRows.has(key)) validatorRows.set(key, extra++);
  }

  function add(id: string, x: number, y: number, content: ReactNode) {
    nodes.push({
      id,
      type: "step",
      position: positions[id] ?? { x, y },
      data: {
        content,
        agent: agents.has(id),
        validator: validatorRows.has(id),
        canSend: agents.has(id) || validatorOwners.get(id)?.length === 1,
        hasInput: !destinations.has(id),
        hasApprovalHandoff: approvalSources.has(id),
      },
    });
  }
  function link(
    source: string,
    target: string,
    options: Partial<BuiltInEdge> = {},
  ) {
    edges.push({
      id: JSON.stringify([source, target]),
      source,
      target,
      ...options,
    });
  }

  add("input", 0, middle, input);
  routes.forEach(({ agent, validators: chain, next }, row) => {
    const number = row + 1;
    add(agent, 232, row * rowHeight, renderStep(agent, number));
    if (!destinations.has(agent)) link("input", agent);
    const last = chain.at(-1);
    if (last) {
      const target = next ?? "output";
      const id = JSON.stringify([last, target]);
      const approval = approvals.get(id);
      const owner = { agent, number };
      if (approval) approval.owners.push(owner);
      else approvals.set(id, { source: last, target, owners: [owner] });
    } else if (next) {
      link(agent, next, {
        type: "smoothstep",
        targetHandle: "handoff",
        label: "Direct",
        ...edgeLabel,
      });
    } else {
      link(
        agent,
        "output",
        validators.length
          ? { type: "smoothstep", pathOptions: { stepPosition: 0.99 } }
          : {},
      );
    }
    chain.forEach((key, index) => {
      link(
        agent,
        key,
        chain.length > 1
          ? {
              label: index + 1,
              ...edgeLabel,
            }
          : {},
      );
    });
  });
  for (const { source, target, owners } of approvals.values()) {
    const shared = validatorOwners.get(source)?.length !== owners.length;
    if (target !== "output") approvalSources.add(source);
    link(source, target, {
      ...(target !== "output" && {
        type: "smoothstep",
        // Route back through the gutter, not across the validator column.
        sourceHandle: "approval",
        targetHandle: "handoff",
      }),
      label: shared
        ? `Approved · ${owners.map(({ number }) => `#${number}`).join(", ")}`
        : "Approved",
      ariaLabel: `Approved results from ${owners.map(({ agent }) => nameOf(agent)).join(", ")} go to ${target === "output" ? "the orchestrator" : nameOf(target)}`,
      ...edgeLabel,
    });
  }
  for (const [key, row] of validatorRows) {
    add(key, routes.length ? 560 : 232, row * rowHeight, renderStep(key));
  }
  if (routes.length)
    add("output", validators.length ? 828 : 500, middle, output);

  function connectionAction({ source, target }: Connection | Edge) {
    if (disabled) return;
    const route = agents.get(source);
    if (
      route &&
      validatorRows.has(target) &&
      !route.validators.includes(target)
    ) {
      return { apply: onLink, agent: route.agent, target };
    }
    const owners = validatorOwners.get(source);
    const agent =
      route?.agent ?? (owners?.length === 1 ? owners[0] : undefined);
    if (agent && canSetRouteNext(agents, agent, target)) {
      return { apply: onSetNext, agent, target };
    }
    return undefined;
  }

  return (
    <div
      className="overflow-hidden rounded-lg border border-border bg-background [--xy-controls-button-background-color:var(--card)] [--xy-controls-button-background-color-hover:var(--accent)] [--xy-controls-button-border-color:var(--border)] [--xy-controls-button-color:var(--foreground)]"
      style={{ height: Math.min(480, 160 + extra * 108) }}
    >
      <ReactFlow
        aria-label="Agent workflow"
        nodes={nodes}
        nodeTypes={nodeTypes}
        nodeOrigin={[0, 0.5]}
        edges={edges}
        defaultEdgeOptions={edgeOptions}
        minZoom={0.05}
        maxZoom={2}
        nodesConnectable={!disabled}
        nodesDraggable={!disabled}
        elementsSelectable={false}
        edgesFocusable={false}
        nodesFocusable={false}
        deleteKeyCode={null}
        zoomOnDoubleClick={false}
        zoomOnScroll={false}
        preventScrolling={false}
        proOptions={{ hideAttribution: true }}
        onNodesChange={(changes) => {
          for (const change of changes) {
            if (change.type !== "position" || !change.position) continue;
            const { id, position } = change;
            setPositions((current) => ({ ...current, [id]: position }));
          }
        }}
        isValidConnection={(edge) => Boolean(connectionAction(edge))}
        onConnect={(edge) => {
          const action = connectionAction(edge);
          action?.apply(action.agent, action.target);
        }}
      >
        <Background gap={18} size={1} color="var(--border)" />
        <CanvasControls
          key={`${routes.length}-${validators.length}-${extra}`}
        />
      </ReactFlow>
    </div>
  );
}
