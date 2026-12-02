import { Globe, Terminal } from "lucide-react";
import { Switch } from "../components/ui/switch";
import { serverSummary, type useMcpConfig } from "./use-mcp-config";

export function McpServerList({
  mcp,
  empty,
}: {
  mcp: ReturnType<typeof useMcpConfig>;
  empty: string;
}) {
  if (!mcp.servers.length)
    return <p className="text-sm text-muted-foreground">{empty}</p>;
  return (
    <ul className="divide-y divide-border rounded-lg border border-border bg-card">
      {mcp.servers.map(({ name, server }) => {
        const enabled = server.enabled !== false;
        const summary = serverSummary(server);
        const Icon = typeof server.url === "string" ? Globe : Terminal;
        return (
          <li
            key={name}
            className="flex min-w-0 items-center gap-3 px-3 py-2.5"
          >
            <Icon
              aria-hidden="true"
              className="size-4 shrink-0 text-muted-foreground"
            />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium" title={name}>
                {name}
              </p>
              <p
                className="truncate font-mono text-xs text-muted-foreground"
                title={summary}
              >
                {summary}
              </p>
            </div>
            <span className="hidden text-xs text-muted-foreground sm:inline">
              {enabled ? "On" : "Off"}
            </span>
            <Switch
              checked={enabled}
              aria-label={`Use ${name} in new sessions`}
              disabled={mcp.busy}
              onCheckedChange={(next) => mcp.setEnabled(name, next)}
            />
          </li>
        );
      })}
    </ul>
  );
}
