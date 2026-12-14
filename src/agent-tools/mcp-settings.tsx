import { invoke } from "@tauri-apps/api/core";
import { Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "../components/ui/button";
import { InlineError } from "../components/ui/inline-error";
import { errorText } from "../engine/pi-events";
import { McpAddServer } from "./mcp-add-server";
import { McpServerList } from "./mcp-server-list";
import { ResourceDiscovery } from "./resource-discovery";
import { emptyMcpConfig, useMcpConfig } from "./use-mcp-config";

export function McpRestartNote({
  saved,
  restartSession,
}: {
  saved: boolean;
  restartSession?: (() => void) | undefined;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p role="status" className="text-xs text-muted-foreground">
        {saved
          ? "Saved for new sessions. Existing sessions are unchanged."
          : "Changes apply to new sessions, not open ones."}
      </p>
      {saved && restartSession && (
        <Button size="sm" variant="outline" onClick={restartSession}>
          Restart current session
        </Button>
      )}
    </div>
  );
}

type ServerStatus = { name: string; enabled: boolean; tools: number };

function McpStatus({ available }: { available: boolean }) {
  const [results, setResults] = useState<ServerStatus[] | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  async function check() {
    setChecking(true);
    setResults(null);
    setError("");
    try {
      setResults(
        await invoke<ServerStatus[]>("provider_settings_action", {
          action: "mcpStatus",
        }),
      );
    } catch (reason) {
      setError(
        errorText(reason, "Could not check the current session’s servers."),
      );
    } finally {
      setChecking(false);
    }
  }
  return (
    <section
      aria-label="Current session connections"
      className="space-y-2 border-t border-border pt-3"
    >
      <Button
        size="sm"
        variant="outline"
        disabled={!available || checking}
        onClick={() => void check()}
      >
        {checking ? "Checking…" : "Check current session connections"}
      </Button>
      {!available && (
        <p className="text-xs text-muted-foreground">
          Start or return to an idle standalone session to check connections.
          Stack coordinator connections are not available here.
        </p>
      )}
      {error && <InlineError message={error} />}
      {results &&
        (results.length ? (
          <ul aria-label="Server status" className="space-y-1 text-sm">
            {results.map(({ name, enabled, tools }) => (
              <li key={name}>
                {name}:{" "}
                {enabled
                  ? tools
                    ? `Connected · ${tools} ${tools === 1 ? "tool" : "tools"}`
                    : "No tools reported yet"
                  : "Disabled"}
              </li>
            ))}
          </ul>
        ) : (
          <p role="status" className="text-sm text-muted-foreground">
            No servers are loaded by this session.
          </p>
        ))}
    </section>
  );
}

export function McpSettings({
  onDirtyChange,
  restartSession,
  canCheck = false,
}: {
  onDirtyChange?: ((dirty: boolean) => void) | undefined;
  restartSession?: (() => void) | undefined;
  canCheck?: boolean;
}) {
  const mcp = useMcpConfig();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const current = mcp.servers.find(({ name }) => name === editing);
  const formOpen = adding || Boolean(current);
  useEffect(
    () => onDirtyChange?.(mcp.dirty || formOpen),
    [onDirtyChange, mcp.dirty, formOpen],
  );
  const [editorOpen, setEditorOpen] = useState(false);
  const [confirmReload, setConfirmReload] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const blocked = !mcp.parsed
    ? "Fix the JSON configuration below before adding a server."
    : mcp.dirty
      ? "Save or discard your JSON edits before adding a server."
      : null;

  function closeAdd() {
    setAdding(false);
    setEditing(null);
    requestAnimationFrame(() => addButton.current?.focus());
  }

  return (
    <section aria-labelledby="mcp-heading" className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-48">
          <h2 id="mcp-heading" className="text-lg font-semibold">
            MCP servers
          </h2>
          <p className="text-sm text-muted-foreground">
            Give the agent extra tools. Shared servers apply to standalone
            sessions and stack repository work. The stack coordinator does not
            connect to servers.
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            In WSL sessions, servers on <strong>This PC</strong> run on Windows
            and ARMETIQ connects them to the session. Choose{" "}
            <strong>Remote machine</strong> when the command is installed there
            too.
          </p>
        </div>
        <Button
          ref={addButton}
          aria-expanded={adding}
          aria-controls={adding ? "mcp-add-server" : undefined}
          disabled={mcp.busy || !mcp.loaded || Boolean(blocked) || formOpen}
          onClick={() => setAdding(!adding)}
        >
          <Plus aria-hidden="true" /> Add server
        </Button>
      </div>
      {mcp.error && (
        <InlineError
          message={mcp.error}
          action={{
            label: "Reload settings",
            disabled: mcp.busy,
            onClick: () => {
              if (mcp.dirty) setConfirmReload(true);
              else mcp.reload();
            },
          }}
        />
      )}
      {confirmReload && mcp.dirty && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span>Discard your JSON edits and reload?</span>
          <Button
            size="sm"
            variant="outline"
            disabled={mcp.busy}
            onClick={() => {
              setConfirmReload(false);
              mcp.reload();
            }}
          >
            Discard and reload
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setConfirmReload(false)}
          >
            Cancel
          </Button>
        </div>
      )}
      {!mcp.loaded ? (
        !mcp.error && (
          <p role="status" className="text-sm text-muted-foreground">
            Loading MCP servers…
          </p>
        )
      ) : (
        <>
          {formOpen && (
            <McpAddServer
              key={current?.name ?? "new"}
              current={current}
              busy={mcp.busy}
              onAdd={async (name, server) => {
                const error = await (current
                  ? mcp.update(name, server)
                  : mcp.add(name, server));
                if (!error) closeAdd();
                return error;
              }}
              onCancel={closeAdd}
            />
          )}
          {mcp.parsed && (
            <McpServerList
              mcp={mcp}
              editing={formOpen}
              onEdit={setEditing}
              empty="No servers yet. Add one, or import one you already use in another tool."
            />
          )}
          {blocked && (
            <p className="text-sm text-muted-foreground">{blocked}</p>
          )}
          <McpRestartNote saved={mcp.saved} restartSession={restartSession} />
          <McpStatus available={canCheck} />
          <Collapsible
            // Unsaved or invalid JSON keeps the editor open.
            open={editorOpen || mcp.dirty || !mcp.parsed}
            onOpenChange={setEditorOpen}
            className="group rounded-lg border border-border bg-card p-4"
          >
            <CollapsibleTrigger className="w-fit text-left cursor-pointer text-sm font-medium">
              Edit configuration (JSON)
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div className="mt-3 space-y-3">
                <label htmlFor="mcp-json" className="sr-only">
                  Server configuration (JSON)
                </label>
                <p id="mcp-help" className="text-sm text-muted-foreground">
                  Add, change, or remove entries under <code>mcpServers</code>.
                  Use <code>url</code> for HTTP servers, or <code>command</code>{" "}
                  and <code>args</code> for local ones. Only add servers you
                  trust: local commands run with your permissions. Use
                  environment variables instead of pasting secrets.
                </p>
                <Textarea
                  id="mcp-json"
                  aria-describedby="mcp-help"
                  spellCheck={false}
                  autoComplete="off"
                  disabled={mcp.busy}
                  rows={8}
                  className="resize-y font-mono text-xs leading-relaxed"
                  value={mcp.draft}
                  onChange={(event) => mcp.edit(event.target.value)}
                />
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    disabled={mcp.busy || !mcp.dirty}
                    onClick={() => void mcp.persist(mcp.draft)}
                  >
                    {mcp.busy ? "Saving…" : "Save JSON"}
                  </Button>
                  {mcp.dirty && (
                    <Button
                      variant="ghost"
                      disabled={mcp.busy}
                      onClick={() => {
                        mcp.edit(mcp.original ?? emptyMcpConfig);
                        mcp.setError(null);
                      }}
                    >
                      Discard edits
                    </Button>
                  )}
                </div>
              </div>
            </CollapsibleContent>
          </Collapsible>
        </>
      )}
      <ResourceDiscovery scope="user" />
    </section>
  );
}
