import { cn } from "cn";
import {
  Bot,
  Check,
  ChevronDown,
  CornerDownLeft,
  Plus,
  ShieldCheck,
  Workflow,
} from "lucide-react";
import { useId, useRef } from "react";
import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { AgentRoute } from "../../engine/pi-workspace-state";

import { canSetRouteNext } from "./agent-flow";
import { AgentFlowCanvas } from "./agent-flow-canvas";

type FlowNodeInfo = {
  name: string;
  model: string;
  note?: string | null;
  invalid?: boolean;
};
type Role = "orchestrator" | "agent" | "validator";

export function AgentFlowEditor({
  routes,
  orchestrator,
  nodes,
  selected,
  disabled,
  editPanel,
  addAgentId,
  onSelect,
  onAddAgent,
  onAddValidator,
  onLinkValidator,
  onSetNext,
  onMoveValidator,
  onUnlinkValidator,
}: {
  routes: AgentRoute[];
  orchestrator: FlowNodeInfo;
  nodes: Map<string, FlowNodeInfo>;
  selected: string;
  disabled: boolean;
  editPanel: string;
  addAgentId: string;
  onSelect: (key: string) => void;
  onAddAgent: (() => void) | undefined;
  onAddValidator: (() => void) | undefined;
  onLinkValidator: (agent: string, validator: string) => void;
  onSetNext: (agent: string, next: string | undefined) => void;
  onMoveValidator: (agent: string, index: number, direction: -1 | 1) => void;
  onUnlinkValidator: (agent: string, validator: string) => void;
}) {
  const titleId = useId();
  const creating = useRef(false);
  const agents = new Map(routes.map((route) => [route.agent, route]));
  const validators = [...nodes.keys()].filter((key) => !agents.has(key));
  const actions = [
    { label: "Add agent", add: onAddAgent, id: addAgentId },
    { label: "Add validator", add: onAddValidator },
  ];

  function node(
    key: string,
    role: Role,
    info: FlowNodeInfo,
    agentNumber?: number,
  ) {
    return (
      <FlowNode
        role={role}
        info={info}
        agentNumber={agentNumber}
        connections={
          routes.filter((route) => route.validators.includes(key)).length
        }
        selected={selected === key}
        editPanel={editPanel}
        disabled={disabled}
        onSelect={() => onSelect(key)}
      />
    );
  }

  function destinationItem(route: AgentRoute, next?: string) {
    const checked = route.next === next;
    return (
      <DropdownMenuItem
        key={next ?? "orchestrator"}
        role="menuitemradio"
        aria-checked={checked}
        className="wrap-anywhere"
        disabled={!canSetRouteNext(agents, route.agent, next)}
        onSelect={() => onSetNext(route.agent, next)}
      >
        <Check aria-hidden="true" className={cn(!checked && "invisible")} />
        {next ? nodes.get(next)?.name : "Return to orchestrator"}
      </DropdownMenuItem>
    );
  }

  function renderStep(key: string, agentNumber?: number) {
    const info = nodes.get(key);
    if (!info) return null;
    const route = agents.get(key);
    if (!route) return node(key, "validator", info);
    const available = validators.filter((id) => !route.validators.includes(id));
    return (
      <div className="relative">
        {node(key, "agent", info, agentNumber)}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              className="nodrag absolute top-0 right-2"
              aria-label={`Workflow options for ${info.name}`}
              disabled={disabled}
              size="icon-sm"
              variant="ghost"
            >
              <ChevronDown aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuLabel>
              {route.validators.length
                ? "After approval, send to"
                : "Send result to"}
            </DropdownMenuLabel>
            <DropdownMenuGroup aria-label="Next destination">
              {destinationItem(route)}
              {routes.map(
                ({ agent }) => agent !== key && destinationItem(route, agent),
              )}
            </DropdownMenuGroup>
            {validators.length > 0 && <DropdownMenuSeparator />}
            {route.validators.map((id, index) => (
              <div key={id}>
                <DropdownMenuLabel className="max-w-64 wrap-anywhere">
                  {index + 1}. {nodes.get(id)?.name}
                </DropdownMenuLabel>
                {index > 0 && (
                  <DropdownMenuItem
                    onSelect={() => onMoveValidator(key, index, -1)}
                  >
                    Move earlier
                  </DropdownMenuItem>
                )}
                {index < route.validators.length - 1 && (
                  <DropdownMenuItem
                    onSelect={() => onMoveValidator(key, index, 1)}
                  >
                    Move later
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onSelect={() => onUnlinkValidator(key, id)}>
                  Disconnect
                </DropdownMenuItem>
              </div>
            ))}
            {route.validators.length > 0 && available.length > 0 && (
              <DropdownMenuSeparator />
            )}
            {available.map((id) => (
              <DropdownMenuItem
                key={id}
                className="max-w-64 wrap-anywhere"
                onSelect={() => onLinkValidator(key, id)}
              >
                Connect {nodes.get(id)?.name}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    );
  }

  return (
    <section
      aria-labelledby={titleId}
      className="space-y-3 border-t border-border pt-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h4 id={titleId} className="mr-auto text-sm font-medium">
          Workflow
        </h4>
        {actions.map(({ label, add, id }) => (
          <Button
            key={label}
            id={id}
            size="sm"
            variant="outline"
            disabled={disabled || !add}
            onClick={add}
          >
            <Plus aria-hidden="true" />
            {label}
          </Button>
        ))}
      </div>
      <p className="text-sm text-muted-foreground">
        Drag to connect steps, or use the agent menu. Results move on after all
        validators approve. A rejection automatically returns to the same agent
        session.
      </p>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div>
            <AgentFlowCanvas
              routes={routes}
              validators={validators}
              disabled={disabled}
              onLink={onLinkValidator}
              onSetNext={onSetNext}
              nameOf={(key) => nodes.get(key)?.name ?? key}
              input={node("", "orchestrator", orchestrator)}
              output={
                <div className="flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-3 text-sm">
                  <CornerDownLeft
                    className="size-4 text-primary"
                    aria-hidden="true"
                  />
                  <span>
                    <span className="block text-xs text-muted-foreground">
                      Output
                    </span>
                    Return to
                    <br />
                    orchestrator
                  </span>
                </div>
              }
              renderStep={renderStep}
            />
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent
          onCloseAutoFocus={(event) => {
            if (creating.current) event.preventDefault();
            creating.current = false;
          }}
        >
          {actions.map(({ label, add }) => (
            <ContextMenuItem
              key={label}
              disabled={disabled || !add}
              onSelect={() => {
                creating.current = true;
                add?.();
              }}
            >
              <Plus aria-hidden="true" />
              {label}
            </ContextMenuItem>
          ))}
        </ContextMenuContent>
      </ContextMenu>
      {routes.length === 0 && (
        <p className="text-xs text-muted-foreground">
          The orchestrator works on its own until you add an agent.
        </p>
      )}
    </section>
  );
}

function FlowNode({
  role,
  info,
  agentNumber,
  connections,
  selected,
  editPanel,
  disabled,
  onSelect,
}: {
  role: Role;
  info: FlowNodeInfo;
  agentNumber: number | undefined;
  connections: number;
  selected: boolean;
  editPanel: string;
  disabled: boolean;
  onSelect: () => void;
}) {
  const Icon =
    role === "orchestrator" ? Workflow : role === "agent" ? Bot : ShieldCheck;
  return (
    <Button
      aria-label={
        role === "orchestrator"
          ? "Edit orchestrator"
          : `Edit ${role} ${info.name}`
      }
      aria-description={
        agentNumber === undefined ? undefined : `Agent number ${agentNumber}`
      }
      aria-pressed={selected}
      aria-controls={editPanel}
      variant="outline"
      disabled={disabled}
      onClick={onSelect}
      className={cn(
        "h-auto min-h-20 w-55 justify-start gap-2 bg-card px-3 py-2 text-left dark:bg-card",
        role === "orchestrator" && "w-46",
        role === "agent" && "pr-11",
        selected && "border-primary bg-primary/10 dark:bg-primary/10",
      )}
    >
      <Icon
        aria-hidden="true"
        className={
          role === "validator" ? "text-muted-foreground" : "text-primary"
        }
      />
      <span className="min-w-0">
        <span className="block text-xs font-normal text-primary">
          {role === "orchestrator"
            ? "Input"
            : role === "agent"
              ? `Agent #${agentNumber}`
              : connections === 0
                ? "Validator · Not connected"
                : connections > 1
                  ? "Shared validator"
                  : "Validator"}
        </span>
        <span
          className="line-clamp-2 whitespace-normal wrap-anywhere"
          title={info.name}
        >
          {info.name}
        </span>
        <span
          className="line-clamp-2 whitespace-normal wrap-anywhere text-xs font-normal text-muted-foreground"
          title={info.model}
        >
          {info.model}
        </span>
        {info.note && (
          <span
            className="block truncate text-xs font-normal text-muted-foreground"
            title={info.note}
          >
            {info.note}
          </span>
        )}
        {info.invalid && (
          <span className="block text-xs font-normal text-destructive">
            Check settings
          </span>
        )}
      </span>
    </Button>
  );
}
