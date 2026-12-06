import { Plus } from "lucide-react";
import { useRef, useState } from "react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "../components/ui/button";
import { InlineError } from "../components/ui/inline-error";
import { McpAddServer } from "./mcp-add-server";
import { McpServerList } from "./mcp-server-list";
import { ResourceDiscovery } from "./resource-discovery";
import { emptyMcpConfig, useMcpConfig } from "./use-mcp-config";

export function McpRestartNote({ saved }: { saved: boolean }) {
  return (
    <p role="status" className="text-xs text-muted-foreground">
      {saved ? "Saved. " : ""}Changes apply to new sessions. Restart ARMETIQ to
      update open sessions.
    </p>
  );
}

export function McpSettings() {
  const mcp = useMcpConfig();
  const [adding, setAdding] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const blocked = !mcp.parsed
    ? "Fix the JSON configuration below before adding a server."
    : mcp.dirty
      ? "Save or discard your JSON edits before adding a server."
      : null;

  function closeAdd() {
    setAdding(false);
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
            Give the agent extra tools. Servers are shared by every workspace.
            Stack sessions don’t connect to MCP servers.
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
          disabled={mcp.busy || !mcp.loaded || Boolean(blocked)}
          title={blocked ?? undefined}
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
              if (
                mcp.dirty &&
                !window.confirm("Discard your JSON edits and reload?")
              )
                return;
              mcp.reload();
            },
          }}
        />
      )}
      {!mcp.loaded ? (
        !mcp.error && (
          <p role="status" className="text-sm text-muted-foreground">
            Loading MCP servers…
          </p>
        )
      ) : (
        <>
          {adding && (
            <McpAddServer
              busy={mcp.busy}
              onAdd={async (name, server) => {
                const error = await mcp.add(name, server);
                if (!error) closeAdd();
                return error;
              }}
              onCancel={closeAdd}
            />
          )}
          {mcp.parsed && (
            <McpServerList
              mcp={mcp}
              empty="No servers yet. Add one, or import one you already use in another tool."
            />
          )}
          {blocked && (
            <p className="text-sm text-muted-foreground">{blocked}</p>
          )}
          <McpRestartNote saved={mcp.saved} />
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
