import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { errorText } from "../engine/pi-events";

export type McpServer = { url: string } | { command: string; args: string[] };

/** Where a command server runs for WSL sessions. Pi ignores this ARMETIQ field. */
export type McpRunsOn = "local" | "remote";
const runsOnField = "armetiqRunsOn";

export function serverRunsOn(server: Record<string, unknown>): McpRunsOn {
  return server[runsOnField] === "remote" ? "remote" : "local";
}

export const emptyMcpConfig = '{\n  "mcpServers": {}\n}\n';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parse(text: string) {
  try {
    const config: unknown = JSON.parse(text);
    if (
      isObject(config) &&
      (config.mcpServers === undefined || isObject(config.mcpServers))
    ) {
      return { config, servers: config.mcpServers ?? {} };
    }
  } catch {
    // Keep invalid drafts editable; saving reports the exact JSON error.
  }
  return null;
}

function serialize(
  config: Record<string, unknown>,
  servers: Record<string, unknown>,
) {
  return `${JSON.stringify({ ...config, mcpServers: servers }, null, 2)}\n`;
}

export function serverSummary(server: Record<string, unknown>) {
  if (typeof server.url === "string") return server.url;
  if (typeof server.command === "string") {
    const args = Array.isArray(server.args)
      ? server.args.filter((arg) => typeof arg === "string")
      : [];
    return [server.command, ...args].join(" ");
  }
  return "Custom configuration";
}

/** Reads and writes the shared MCP configuration file. */
export function useMcpConfig() {
  const [original, setOriginal] = useState<string | null | undefined>();
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload rereads the config
  useEffect(() => {
    let current = true;
    void invoke<string | null>("mcp_settings").then(
      (text) => {
        if (!current) return;
        setOriginal(text);
        setDraft(text ?? emptyMcpConfig);
      },
      (error) => {
        if (current) setError(errorText(error, "Could not load MCP settings."));
      },
    );
    return () => {
      current = false;
    };
  }, [attempt]);

  const parsed = parse(draft);
  const servers = parsed
    ? Object.entries(parsed.servers).flatMap(([name, server]) =>
        isObject(server) ? [{ name, server }] : [],
      )
    : [];
  const loaded = original !== undefined;
  const dirty = loaded && draft !== (original ?? emptyMcpConfig);

  function edit(text: string) {
    setDraft(text);
    setSaved(false);
  }

  async function persist(config: string) {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      await invoke("save_mcp_settings", { original, config });
      setOriginal(config);
      setDraft(config);
      setSaved(true);
      return null;
    } catch (error) {
      const message = errorText(error, "Could not save MCP settings.");
      setError(message);
      return message;
    } finally {
      setBusy(false);
    }
  }

  async function add(name: string, server: McpServer) {
    if (!parsed || dirty)
      return "Save or discard JSON edits before adding a server.";
    const key = name.replaceAll("-", "_");
    if (servers.some((item) => item.name.replaceAll("-", "_") === key)) {
      return "A server with this name already exists. Choose another name.";
    }
    return persist(
      serialize(parsed.config, { ...parsed.servers, [name]: server }),
    );
  }

  async function update(name: string, value: McpServer) {
    if (!parsed || dirty)
      return "Save or discard JSON edits before editing a server.";
    const server = parsed.servers[name];
    if (!isObject(server)) return "This server is no longer configured.";
    return persist(
      serialize(parsed.config, {
        ...parsed.servers,
        [name]: { ...server, ...value },
      }),
    );
  }

  /** Saves immediately unless the JSON has unsaved edits. */
  function setEnabled(name: string, enabled: boolean) {
    if (!parsed) return;
    const server = parsed.servers[name];
    if (!isObject(server)) return;
    const text = serialize(parsed.config, {
      ...parsed.servers,
      [name]: { ...server, enabled },
    });
    if (dirty) edit(text);
    else void persist(text);
  }

  /** Saves immediately unless the JSON has unsaved edits. */
  function setRunsOn(name: string, runsOn: McpRunsOn) {
    if (!parsed) return;
    const server = parsed.servers[name];
    if (!isObject(server)) return;
    const { [runsOnField]: _previous, ...rest } = server;
    const text = serialize(parsed.config, {
      ...parsed.servers,
      [name]: runsOn === "remote" ? { ...rest, [runsOnField]: runsOn } : rest,
    });
    if (dirty) edit(text);
    else void persist(text);
  }

  function remove(name: string) {
    if (!parsed || dirty) return;
    const { [name]: _removed, ...rest } = parsed.servers;
    void persist(serialize(parsed.config, rest));
  }

  function reload() {
    setOriginal(undefined);
    setError(null);
    setSaved(false);
    setAttempt((n) => n + 1);
  }

  return {
    original,
    draft,
    busy,
    error,
    setError,
    saved,
    loaded,
    dirty,
    parsed: Boolean(parsed),
    servers,
    edit,
    persist,
    add,
    update,
    setEnabled,
    setRunsOn,
    remove,
    reload,
  };
}
