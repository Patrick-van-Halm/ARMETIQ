import type { SshConnection } from "./ssh-connection-fields";

export function isConnectionComplete(
  connection: SshConnection,
  hasPassword: boolean,
) {
  const port = Number(connection.port);
  return (
    (connection.auth === "key" || hasPassword) &&
    connection.host.trim() !== "" &&
    connection.user.trim() !== "" &&
    /^\d+$/.test(connection.port) &&
    port > 0 &&
    port <= 65535
  );
}

export function sshTarget(
  connection: SshConnection,
  extra: Record<string, unknown>,
) {
  return {
    kind: "ssh" as const,
    host: connection.host.trim(),
    port: Number(connection.port),
    user: connection.user.trim(),
    key: connection.auth === "key" ? connection.key || null : null,
    ...extra,
  };
}
