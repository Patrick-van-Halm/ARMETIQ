import { invoke } from "@tauri-apps/api/core";
import { RefreshCw } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { ExtendingText } from "@/components/ui/extending-text";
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
    repo?: string;
    approval: { id: string; allowed: boolean } | null;
  }[];
  notes: string[];
};

const copy = {
  user: {
    title: "Servers from other tools",
    help: "Discovered in Claude Code, Codex, and Zed. Allow only servers you trust to run on your computer. New standalone sessions load allowed entries automatically; ARMETIQ settings take precedence.",
    none: "No MCP servers found in other tools.",
  },
  workspace: {
    title: "Found in this workspace",
    help: "Allow only servers you trust to run on your computer. Changes apply to new sessions. Close open sessions to disconnect their servers.",
    none: "No MCP configs in this workspace.",
  },
  skills: {
    title: "Skills in this workspace",
    help: "Files found in this checkout. ARMETIQ loads supported project skills according to project trust and skill settings.",
    none: "No skill files in this workspace.",
  },
} as const;

export function ResourceDiscovery({
  scope,
  stack = false,
}: {
  scope: "user" | "workspace" | "skills";
  stack?: boolean;
}) {
  const [result, setResult] = useState<Discovery | null>(null);
  const [scanning, setScanning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const text = copy[scope];

  async function scan(includeRemote = false) {
    setScanning(true);
    setError(null);
    try {
      const found = await invoke<Discovery>("discover_resources", {
        skills: scope === "skills",
        includeRemote,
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

  const scanOnOpen = useEffectEvent(() => void scan());
  useEffect(() => {
    // aislop-ignore-next-line react/set-state-in-effect -- scan the engine when the discovery panel opens
    scanOnOpen();
  }, []);

  const entries = result?.entries ?? [];
  async function toggleApproval(id: string, allowed: boolean) {
    setSaving(true);
    setApprovalError(null);
    try {
      await invoke("set_external_mcp_approval", {
        id,
        workspace: scope === "workspace",
        allowed,
      });
      setResult(
        (current) =>
          current && {
            ...current,
            entries: current.entries.map((entry) =>
              entry.approval?.id === id
                ? { ...entry, approval: { id, allowed } }
                : entry,
            ),
          },
      );
    } catch (error) {
      setApprovalError(errorText(error, "Could not update MCP approval."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-label={text.title} className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-48">
          <h3 className="text-sm font-semibold">{text.title}</h3>
          <p className="text-sm text-muted-foreground">
            {stack && scope === "skills"
              ? "Skills found in each repository. Allow them below before starting a new stack session."
              : text.help}
          </p>
        </div>
        <Button
          variant="ghost"
          size="sm"
          disabled={scanning || saving}
          onClick={() => void scan(true)}
        >
          <RefreshCw aria-hidden="true" /> Scan
        </Button>
      </div>
      {scanning && (
        <p role="status" className="text-sm text-muted-foreground">
          Scanning…
        </p>
      )}
      {error && <InlineError message={error} />}
      {approvalError && <InlineError message={approvalError} />}
      {result && !scanning && (
        <>
          {entries.length ? (
            <ul className="divide-y divide-border border-y border-border">
              {entries.map(
                ({ name, source, path, workspace, repo, approval }) => (
                  <li
                    key={JSON.stringify([workspace, path, name])}
                    className="flex items-center justify-between gap-3 py-2 text-sm"
                  >
                    <div className="min-w-0">
                      <p className="flex min-w-0 items-baseline gap-2">
                        <ExtendingText className="font-medium">
                          {name}
                        </ExtendingText>
                        <span className="shrink-0 text-xs text-muted-foreground">
                          {source}
                        </span>
                      </p>
                      {repo && (
                        <p className="text-xs text-muted-foreground">
                          <ExtendingText>From {repo}</ExtendingText>
                        </p>
                      )}
                      <p className="font-mono text-xs text-muted-foreground">
                        <ExtendingText>{displayPath(path)}</ExtendingText>
                      </p>
                    </div>
                    {approval && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="shrink-0"
                        aria-label={`${approval.allowed ? "Block" : "Allow"} ${name}`}
                        disabled={saving}
                        onClick={() =>
                          void toggleApproval(approval.id, !approval.allowed)
                        }
                      >
                        {approval.allowed ? "Block" : "Allow"}
                      </Button>
                    )}
                  </li>
                ),
              )}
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
