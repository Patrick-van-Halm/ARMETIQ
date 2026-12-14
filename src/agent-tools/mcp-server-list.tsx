import { Globe, Terminal } from "lucide-react";
import { useState } from "react";
import { OptionSelect } from "@/components/option-select";
import { ExtendingText } from "@/components/ui/extending-text";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Switch } from "../components/ui/switch";
import {
  serverRunsOn,
  serverSummary,
  type useMcpConfig,
} from "./use-mcp-config";

const runsOnOptions = [
  { value: "local", label: "This PC" },
  { value: "remote", label: "Remote machine" },
];

export function McpServerList({
  mcp,
  empty,
  onEdit,
  editing = false,
}: {
  mcp: ReturnType<typeof useMcpConfig>;
  empty: string;
  onEdit?: ((name: string) => void) | undefined;
  editing?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
  const filtered = mcp.servers.filter(({ name }) =>
    name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  if (!mcp.servers.length)
    return <p className="text-sm text-muted-foreground">{empty}</p>;
  return (
    <div className="space-y-2">
      {mcp.servers.length > 1 && (
        <Input
          aria-label="Search MCP servers"
          placeholder="Search MCP servers…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      )}
      {!filtered.length && (
        <p role="status" className="text-sm text-muted-foreground">
          No servers match your search.
        </p>
      )}
      {filtered.length > 0 && (
        <ul className="divide-y divide-border rounded-lg border border-border bg-card">
          {filtered.map(({ name, server }) => {
            const enabled = server.enabled !== false;
            const summary = serverSummary(server);
            const isUrl = typeof server.url === "string";
            const Icon = isUrl ? Globe : Terminal;
            return (
              <li
                key={name}
                className="flex min-w-0 flex-wrap items-center gap-3 px-3 py-2.5"
              >
                <Icon
                  aria-hidden="true"
                  className="size-4 shrink-0 text-muted-foreground"
                />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">
                    <ExtendingText>{name}</ExtendingText>
                  </p>
                  <p className="font-mono text-xs text-muted-foreground">
                    <ExtendingText>{summary}</ExtendingText>
                  </p>
                </div>
                {!isUrl && (
                  <OptionSelect
                    size="sm"
                    className="w-36 shrink-0"
                    label={`Where ${name} runs for WSL sessions`}
                    hoverNote="Where this server runs for WSL sessions. Local sessions always run it on this PC."
                    value={serverRunsOn(server)}
                    options={runsOnOptions}
                    disabled={mcp.busy}
                    onValueChange={(value) =>
                      mcp.setRunsOn(
                        name,
                        value === "remote" ? "remote" : "local",
                      )
                    }
                  />
                )}
                <span className="hidden text-xs text-muted-foreground sm:inline">
                  {enabled ? "On" : "Off"}
                </span>
                <Switch
                  checked={enabled}
                  aria-label={`Use ${name} in new sessions`}
                  disabled={mcp.busy}
                  onCheckedChange={(next) => mcp.setEnabled(name, next)}
                />
                {onEdit &&
                  (removing === name ? (
                    <div className="flex w-full flex-wrap items-center gap-2 text-sm">
                      <span>Remove {name} from new sessions?</span>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={mcp.busy || mcp.dirty || editing}
                        onClick={() => {
                          mcp.remove(name);
                          setRemoving(null);
                        }}
                      >
                        Remove server
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setRemoving(null)}
                      >
                        Cancel
                      </Button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-1">
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Edit ${name}`}
                        disabled={
                          mcp.busy ||
                          mcp.dirty ||
                          editing ||
                          (!isUrl && typeof server.command !== "string")
                        }
                        onClick={() => onEdit(name)}
                      >
                        Edit
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Remove ${name}`}
                        disabled={mcp.busy || mcp.dirty || editing}
                        onClick={() => setRemoving(name)}
                      >
                        Remove
                      </Button>
                    </div>
                  ))}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
