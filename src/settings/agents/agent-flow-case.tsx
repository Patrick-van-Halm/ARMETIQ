import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { AgentCase, ModelSettings } from "../../engine/pi-workspace-state";
import { AgentQuotaFields, withQuota } from "./agent-quota-fields";
import { AgentSubagentFields, withSubagent } from "./agent-subagent-fields";
import { AgentTargetFields } from "./agent-target-fields";

export function AgentFlowCase({
  id,
  role,
  value,
  orphanNames,
  duplicate,
  models,
  nameOf,
  blocked,
  saving,
  onChange,
  onRemove,
}: {
  id: string;
  role: "agent" | "validator";
  value: AgentCase;
  orphanNames: string[];
  duplicate: boolean;
  models: ModelSettings["models"];
  nameOf: (provider: string) => string;
  blocked: boolean;
  saving: boolean;
  onChange: (value: AgentCase) => void;
  onRemove: () => void;
}) {
  const [confirming, setConfirming] = useState(false);

  function confirm(next: boolean) {
    setConfirming(next);
    requestAnimationFrame(() =>
      document.getElementById(`${id}-${next ? "keep" : "remove"}`)?.focus(),
    );
  }

  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <Label htmlFor={`${id}-role-name`}>
          {role === "agent" ? "Agent name" : "Validator name"}
        </Label>
        <Input
          id={`${id}-role-name`}
          value={value.name}
          placeholder={
            role === "agent" ? "e.g. Technical agent" : "e.g. Code reviewer"
          }
          required
          disabled={saving}
          aria-invalid={duplicate || undefined}
          aria-describedby={duplicate ? `${id}-name-error` : undefined}
          onChange={(event) => onChange({ ...value, name: event.target.value })}
        />
        {duplicate && (
          <p id={`${id}-name-error`} className="text-xs text-destructive">
            Another agent or validator already uses this name.
          </p>
        )}
      </div>
      <div className="space-y-1">
        <Label htmlFor={`${id}-description`}>
          {role === "agent" ? "When to delegate" : "What to check"}
        </Label>
        <Textarea
          id={`${id}-description`}
          value={value.description}
          placeholder={
            role === "agent"
              ? "e.g. Implement and test code changes."
              : "e.g. Review changes for bugs before merging."
          }
          required
          disabled={saving}
          onChange={(event) =>
            onChange({ ...value, description: event.target.value })
          }
        />
      </div>
      <AgentTargetFields
        target={value}
        models={models}
        nameOf={nameOf}
        disabled={blocked}
        onChange={(target) => onChange({ ...value, ...target })}
      />
      <AgentSubagentFields
        parent={value}
        kind="case"
        models={models}
        nameOf={nameOf}
        disabled={blocked}
        onChange={(subagent) => onChange(withSubagent(value, subagent))}
      />
      <AgentQuotaFields
        value={value}
        models={models}
        nameOf={nameOf}
        disabled={blocked}
        onChange={(quota) => onChange(withQuota(value, quota))}
      />
      {confirming ? (
        <div className="space-y-2 border-t border-border pt-3">
          <p className="wrap-anywhere text-sm">
            Remove <strong>{value.name.trim() || `this ${role}`}</strong> from
            the workflow?
            {orphanNames.length > 0 && (
              <>
                {" "}
                This also removes its unshared validators:{" "}
                {orphanNames.join(", ")}.
              </>
            )}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="destructive"
              size="sm"
              disabled={saving}
              onClick={onRemove}
            >
              Remove {role}
            </Button>
            <Button
              id={`${id}-keep`}
              variant="ghost"
              size="sm"
              disabled={saving}
              onClick={() => confirm(false)}
            >
              Keep {role}
            </Button>
          </div>
        </div>
      ) : (
        <Button
          id={`${id}-remove`}
          variant="ghost"
          size="sm"
          disabled={saving}
          onClick={() => confirm(true)}
        >
          Remove {role}…
        </Button>
      )}
    </div>
  );
}
