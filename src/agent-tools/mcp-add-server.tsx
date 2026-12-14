import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { OptionSelect } from "@/components/option-select";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "../components/ui/button";
import { InlineError } from "../components/ui/inline-error";
import type { McpServer } from "./use-mcp-config";

export function McpAddServer({
  busy,
  onAdd,
  onCancel,
  current,
}: {
  busy: boolean;
  onAdd: (name: string, server: McpServer) => Promise<string | null>;
  onCancel: () => void;
  current?: { name: string; server: Record<string, unknown> } | undefined;
}) {
  const initialCommand =
    typeof current?.server.command === "string" ? current.server.command : "";
  const initialUrl =
    typeof current?.server.url === "string" ? current.server.url : "";
  const [local, setLocal] = useState(Boolean(initialCommand));
  const [error, setError] = useState<string | null>(null);
  const first = useRef<HTMLInputElement>(null);
  const fieldId = useId();
  useEffect(() => first.current?.focus(), []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const name = current?.name ?? String(fields.get("name") ?? "").trim();
    const address = String(fields.get("address") ?? "").trim();
    if (!/^[A-Za-z0-9_-]+$/.test(name)) {
      setError(
        "Use only letters, numbers, underscores, and hyphens in the server name.",
      );
      return;
    }
    if (!address) {
      setError(
        local ? "Enter the executable name or path." : "Enter the server URL.",
      );
      return;
    }
    if (!local) {
      const url = URL.canParse(address) ? new URL(address) : null;
      if (
        !url ||
        !["https:", "http:"].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.hash
      ) {
        setError(
          "Enter an HTTP or HTTPS endpoint without embedded credentials or a fragment.",
        );
        return;
      }
    }
    const args = String(fields.get("args") ?? "")
      .split(/\r?\n/)
      .filter(Boolean);
    setError(
      await onAdd(name, local ? { command: address, args } : { url: address }),
    );
  }

  return (
    <form
      id="mcp-add-server"
      aria-label={current ? `Edit ${current.name}` : "Add MCP server"}
      className="rounded-lg border border-border bg-card p-4"
      onSubmit={(event) => void submit(event)}
    >
      <fieldset disabled={busy} className="min-w-0 space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor={`${fieldId}-name`}>Server name</Label>
            <Input
              id={`${fieldId}-name`}
              name="name"
              ref={first}
              defaultValue={current?.name}
              readOnly={Boolean(current)}
              placeholder="project-tools"
              autoComplete="off"
              required
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${fieldId}-kind`}>Connection</Label>
            <OptionSelect
              id={`${fieldId}-kind`}
              value={local ? "local" : "http"}
              disabled={Boolean(current)}
              options={[
                { value: "http", label: "HTTP endpoint" },
                { value: "local", label: "Local command (stdio)" },
              ]}
              onValueChange={(value) => {
                setLocal(value === "local");
                setError(null);
              }}
            />
          </div>
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${fieldId}-address`}>
            {local ? "Executable" : "Server URL"}
          </Label>
          <Input
            id={`${fieldId}-address`}
            key={String(local)}
            name="address"
            defaultValue={local ? initialCommand : initialUrl}
            type={local ? "text" : "url"}
            placeholder={
              local ? "Executable name or path" : "https://example.com/mcp"
            }
            required
            autoComplete="off"
          />
        </div>
        {local && (
          <div className="space-y-1">
            <Label htmlFor={`${fieldId}-args`}>Arguments (optional)</Label>
            <Textarea
              id={`${fieldId}-args`}
              name="args"
              defaultValue={
                Array.isArray(current?.server.args)
                  ? current.server.args
                      .filter((item) => typeof item === "string")
                      .join("\n")
                  : ""
              }
              rows={3}
              placeholder="One argument per line; no shell quoting"
              spellCheck={false}
            />
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          {local
            ? "Only add executables you trust. They run with your permissions."
            : "Only add endpoints you trust. Tools can send data to this server."}
        </p>
        {error && <InlineError message={error} />}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit">
            {busy ? "Saving…" : current ? "Save changes" : "Add and enable"}
          </Button>
          <Button type="button" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </fieldset>
    </form>
  );
}
