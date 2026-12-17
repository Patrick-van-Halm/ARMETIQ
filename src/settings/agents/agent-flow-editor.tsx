import { cn } from "cn";
import {
  ArrowDown,
  Bot,
  ChevronDown,
  Plus,
  ShieldCheck,
  Workflow,
} from "lucide-react";
import { useId, useRef } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { AgentRoute } from "../../engine/pi-workspace-state";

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
  onAddValidator: ((agent: string) => void) | undefined;
  onLinkValidator: (agent: string, validator: string) => void;
  onMoveValidator: (agent: string, index: number, direction: -1 | 1) => void;
  onUnlinkValidator: (agent: string, validator: string) => void;
}) {
  const titleId = useId();
  const linked = routes.flatMap(({ validators }) => validators);
  const validatorKeys = [...new Set(linked)];
  const shared = new Set(
    validatorKeys.filter(
      (key) => linked.indexOf(key) !== linked.lastIndexOf(key),
    ),
  );

  function node(key: string, role: Role, info: FlowNodeInfo) {
    return (
      <FlowNode
        role={role}
        info={info}
        shared={shared.has(key)}
        selected={selected === key}
        editPanel={editPanel}
        disabled={disabled}
        onSelect={() => onSelect(key)}
      />
    );
  }

  return (
    <section
      aria-labelledby={titleId}
      className="space-y-3 border-t border-border pt-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h4 id={titleId} className="text-sm font-medium">
            Workflow
          </h4>
          <p className="mt-0.5 text-sm text-muted-foreground">
            The orchestrator assigns tasks. Each agent runs its validators in
            order, then reports back.
          </p>
        </div>
        <Button
          id={addAgentId}
          size="sm"
          variant="outline"
          disabled={disabled || !onAddAgent}
          onClick={onAddAgent}
        >
          <Plus aria-hidden="true" />
          Add agent
        </Button>
      </div>
      <div className="relative flex flex-col items-center rounded-lg border border-border bg-background px-5 py-3">
        {routes.length > 0 && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-9 right-2 bottom-6 left-1/2 rounded-r-xl border-y border-r border-primary/60"
          />
        )}
        <div className="relative w-full max-w-64 bg-background">
          {routes.length > 0 && (
            <span
              aria-hidden="true"
              className="absolute top-[21px] -right-2 size-1.5 rotate-45 border-b border-l border-primary"
            />
          )}
          {node("", "orchestrator", orchestrator)}
        </div>
        {routes.length === 0 ? (
          <p className="mt-2 text-center text-xs text-muted-foreground">
            The orchestrator works on its own until you add an agent.
          </p>
        ) : (
          <>
            <div
              aria-hidden="true"
              className="h-4 border-l border-muted-foreground/50"
            />
            <ul
              aria-label="Agent routes"
              className={cn(
                "grid w-full grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))] gap-y-3",
                routes.length === 1 ? "max-w-64" : "max-w-5xl",
              )}
            >
              {routes.map(({ agent, validators }) => {
                const info = nodes.get(agent);
                if (!info) return null;
                return (
                  <li
                    key={agent}
                    aria-label={`Route for ${info.name}`}
                    className="flex min-w-0 flex-col items-center border-t border-muted-foreground/50 px-2"
                  >
                    <div
                      aria-hidden="true"
                      className="h-3 border-l border-muted-foreground/50"
                    />
                    <div className="flex w-full max-w-64 flex-1 flex-col items-center">
                      <div className="w-full">{node(agent, "agent", info)}</div>
                      {validators.map((key, index) => {
                        const validator = nodes.get(key);
                        if (!validator) return null;
                        return (
                          <div key={key} className="w-full">
                            <ArrowDown
                              aria-hidden="true"
                              className="mx-auto my-0.5 size-3.5 text-muted-foreground"
                            />
                            <div className="flex items-center gap-1">
                              {node(key, "validator", validator)}
                              {(validators.length > 1 || shared.has(key)) && (
                                <DropdownMenu>
                                  <DropdownMenuTrigger asChild>
                                    <Button
                                      aria-label={`Order or unlink ${validator.name} for ${info.name}`}
                                      variant="ghost"
                                      size="icon-sm"
                                      disabled={disabled}
                                    >
                                      <ChevronDown aria-hidden="true" />
                                    </Button>
                                  </DropdownMenuTrigger>
                                  <DropdownMenuContent>
                                    <DropdownMenuItem
                                      disabled={index === 0}
                                      onSelect={() =>
                                        onMoveValidator(agent, index, -1)
                                      }
                                    >
                                      Move earlier
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                      disabled={index === validators.length - 1}
                                      onSelect={() =>
                                        onMoveValidator(agent, index, 1)
                                      }
                                    >
                                      Move later
                                    </DropdownMenuItem>
                                    {shared.has(key) && (
                                      <DropdownMenuItem
                                        onSelect={() =>
                                          onUnlinkValidator(agent, key)
                                        }
                                      >
                                        Remove from this route
                                      </DropdownMenuItem>
                                    )}
                                  </DropdownMenuContent>
                                </DropdownMenu>
                              )}
                            </div>
                          </div>
                        );
                      })}
                      <AddValidator
                        agent={info.name}
                        choices={validatorKeys.flatMap((key) => {
                          const existing = nodes.get(key);
                          return existing && !validators.includes(key)
                            ? [{ key, name: existing.name }]
                            : [];
                        })}
                        disabled={disabled}
                        onCreate={
                          onAddValidator
                            ? () => onAddValidator(agent)
                            : undefined
                        }
                        onLink={(key) => onLinkValidator(agent, key)}
                      />
                      <div
                        aria-hidden="true"
                        className="min-h-3 flex-1 border-l border-primary/60"
                      />
                    </div>
                    <div
                      aria-hidden="true"
                      className="-mx-2 self-stretch border-t border-primary/60"
                    />
                  </li>
                );
              })}
            </ul>
            <div
              aria-hidden="true"
              className="h-2 border-l border-primary/60"
            />
            <p className="relative bg-background px-2 text-xs leading-6 text-primary">
              Return to orchestrator
            </p>
          </>
        )}
      </div>
    </section>
  );
}

function FlowNode({
  role,
  info,
  shared,
  selected,
  editPanel,
  disabled,
  onSelect,
}: {
  role: Role;
  info: FlowNodeInfo;
  shared: boolean;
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
      aria-pressed={selected}
      aria-controls={editPanel}
      variant="outline"
      disabled={disabled}
      onClick={onSelect}
      className={cn(
        "h-auto min-h-9 w-full min-w-0 shrink justify-start gap-2 whitespace-normal px-2.5 py-1.5 text-left",
        selected && "border-primary/60 bg-primary/10",
      )}
    >
      <Icon
        aria-hidden="true"
        className={
          role === "validator" ? "text-muted-foreground" : "text-primary"
        }
      />
      <span className="min-w-0">
        <span className="block wrap-anywhere">{info.name}</span>
        <span className="block wrap-anywhere text-xs font-normal text-muted-foreground">
          {role === "validator" &&
            (shared ? "Shared validator · " : "Validator · ")}
          {info.model}
        </span>
        {info.note && (
          <span className="block wrap-anywhere text-xs font-normal text-muted-foreground">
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

function AddValidator({
  agent,
  choices,
  disabled,
  onCreate,
  onLink,
}: {
  agent: string;
  choices: { key: string; name: string }[];
  disabled: boolean;
  onCreate: (() => void) | undefined;
  onLink: (key: string) => void;
}) {
  const creating = useRef(false);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          className="my-1 justify-start self-start"
          aria-label={`Add validator for ${agent}`}
          variant="ghost"
          size="sm"
          disabled={disabled}
        >
          <Plus aria-hidden="true" />
          Add validator
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        onCloseAutoFocus={(event) => {
          if (!creating.current) return;
          event.preventDefault();
          creating.current = false;
        }}
      >
        <DropdownMenuItem
          disabled={!onCreate}
          onSelect={() => {
            creating.current = true;
            onCreate?.();
          }}
        >
          Create validator
        </DropdownMenuItem>
        {choices.length > 0 && <DropdownMenuSeparator />}
        {choices.map(({ key, name }) => (
          <DropdownMenuItem
            key={key}
            className="max-w-64 wrap-anywhere"
            onSelect={() => onLink(key)}
          >
            Use {name}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
