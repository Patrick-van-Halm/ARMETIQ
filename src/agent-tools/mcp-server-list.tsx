import { Globe, Terminal } from "lucide-react";
import { OptionSelect } from "@/components/option-select";
import { ExtendingText } from "@/components/ui/extending-text";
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
        const isUrl = typeof server.url === "string";
        const Icon = isUrl ? Globe : Terminal;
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
                  mcp.setRunsOn(name, value === "remote" ? "remote" : "local")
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
          </li>
        );
      })}
    </ul>
  );
}
