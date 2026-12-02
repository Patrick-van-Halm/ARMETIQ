import { invoke } from "@tauri-apps/api/core";
import { RefreshCw, Search } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Button } from "../components/ui/button";
import { InlineError } from "../components/ui/inline-error";
import { displayPath } from "../display-path";
import { errorText } from "../engine/pi-events";

type Discovery = {
  entries: {
    name: string;
    source: string;
    path: string;
    workspace: string | null;
  }[];
  notes: string[];
};

const copy = {
  user: {
    title: "Find servers from other tools",
    help: "Looks in Claude Code, Codex, and Zed settings. Nothing is imported or started; copy what you need into the configuration above.",
    action: "Scan other tools",
    none: "No MCP servers found in other tools.",
  },
  workspace: {
    title: "Found in this workspace",
    help: "MCP configs checked into this workspace. ARMETIQ doesn’t load them automatically.",
    action: "Scan again",
    none: "No MCP configs in this workspace.",
  },
  skills: {
    title: "Skills in this workspace",
    help: "Skill files in this workspace’s checkouts. Standalone sessions load them automatically unless a global skill is turned off here.",
    action: "Scan again",
    none: "No skill files in this workspace.",
  },
} as const;

export function ResourceDiscovery({
  scope,
}: {
  scope: "user" | "workspace" | "skills";
}) {
  const [result, setResult] = useState<Discovery | null>(null);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const text = copy[scope];
  const auto = scope !== "user";

  async function scan() {
    setScanning(true);
    setError(null);
    try {
      const found = await invoke<Discovery>("discover_resources", {
        skills: scope === "skills",
      });
      setResult({
        ...found,
        entries: found.entries.filter(
          ({ workspace }) => (workspace === null) === (scope === "user"),
        ),
      });
    } catch (error) {
      setError(errorText(error, "Could not scan for resources."));
    } finally {
      setScanning(false);
    }
  }

  // Scan once when a workspace panel opens.
  const scanOnOpen = useEffectEvent(() => void scan());
  useEffect(() => {
    // aislop-ignore-next-line react/set-state-in-effect -- scans the engine once when a workspace panel opens
    if (auto) scanOnOpen();
  }, [auto]);

  const entries = result?.entries ?? [];
  return (
    <section aria-label={text.title} className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-48">
          <h3 className="text-sm font-semibold">{text.title}</h3>
          <p className="text-sm text-muted-foreground">{text.help}</p>
        </div>
        {(!auto || result || error) && (
          <Button
            variant={auto ? "ghost" : "outline"}
            size={auto ? "sm" : "default"}
            disabled={scanning}
            onClick={() => void scan()}
          >
            {auto ? (
              <RefreshCw aria-hidden="true" />
            ) : (
              <Search aria-hidden="true" />
            )}
            {result && !auto ? "Scan again" : text.action}
          </Button>
        )}
      </div>
      {scanning && (
        <p role="status" className="text-sm text-muted-foreground">
          Scanning…
        </p>
      )}
      {error && <InlineError message={error} />}
      {result && !scanning && (
        <>
          {entries.length ? (
            <ul className="divide-y divide-border border-y border-border">
              {entries.map(({ name, source, path, workspace }) => (
                <li
                  key={JSON.stringify([workspace, path, name])}
                  className="min-w-0 py-2 text-sm"
                >
                  <p className="flex min-w-0 items-baseline gap-2">
                    <span className="min-w-0 truncate font-medium" title={name}>
                      {name}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {source}
                    </span>
                  </p>
                  <p
                    className="truncate font-mono text-xs text-muted-foreground"
                    title={displayPath(path)}
                  >
                    {displayPath(path)}
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <p role="status" className="text-sm text-muted-foreground">
              {text.none}
            </p>
          )}
          {result.notes.length > 0 && (
            <Collapsible className="text-xs text-muted-foreground">
              <CollapsibleTrigger className="w-fit text-left cursor-pointer">
                Scan notes ({new Set(result.notes).size})
              </CollapsibleTrigger>
              <CollapsibleContent>
                <ul className="mt-1 space-y-1">
                  {[...new Set(result.notes)].map((note) => (
                    <li key={note} className="wrap-anywhere">
                      {note}
                    </li>
                  ))}
                </ul>
              </CollapsibleContent>
            </Collapsible>
          )}
        </>
      )}
    </section>
  );
}
