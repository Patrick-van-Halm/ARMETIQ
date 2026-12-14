import { desktopPreferences } from "../../settings/desktop-preferences";
import type { SshConnection } from "./ssh-connection-fields";

const cacheKey = "armetiq:ssh-connections";

export function connectionId({ host, port, user, auth }: SshConnection) {
  return JSON.stringify([
    host.trim().toLowerCase(),
    Number(port),
    user.trim(),
    auth,
  ]);
}

function parseConnection(entry: unknown): SshConnection | null {
  if (
    typeof entry !== "object" ||
    !entry ||
    !("host" in entry) ||
    typeof entry.host !== "string" ||
    !("port" in entry) ||
    typeof entry.port !== "string" ||
    !("user" in entry) ||
    typeof entry.user !== "string" ||
    !("key" in entry) ||
    typeof entry.key !== "string"
  )
    return null;
  const auth =
    "auth" in entry && entry.auth === "password" ? "password" : "key";
  return {
    host: entry.host,
    port: entry.port,
    user: entry.user,
    key: auth === "key" ? entry.key : "",
    auth,
    stored: auth === "password" && "stored" in entry && entry.stored === true,
  };
}

export function connections(): SshConnection[] {
  try {
    const value: unknown = JSON.parse(
      desktopPreferences.read(cacheKey) ?? "[]",
    );
    if (!Array.isArray(value)) return [];
    const rows = new Map<string, SshConnection>();
    for (const item of value) {
      const entry = parseConnection(item);
      if (entry && !rows.has(connectionId(entry)))
        rows.set(connectionId(entry), entry);
    }
    return [...rows.values()];
  } catch {
    return [];
  }
}

export function removeConnection(entry: SshConnection) {
  const next = connections().filter(
    (item) => connectionId(item) !== connectionId(entry),
  );
  desktopPreferences.write(cacheKey, JSON.stringify(next));
  return next;
}

export function saveConnection(entry: SshConnection) {
  const next = [
    entry,
    ...connections().filter(
      (item) => connectionId(item) !== connectionId(entry),
    ),
  ];
  try {
    desktopPreferences.write(cacheKey, JSON.stringify(next));
  } catch {
    // Keep this connection available for the current dialog if the cache is full.
  }
  return next;
}
