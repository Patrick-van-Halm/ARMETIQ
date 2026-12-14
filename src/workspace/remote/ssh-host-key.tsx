import { invoke } from "@tauri-apps/api/core";
import { Button } from "../../components/ui/button";
import type { SshConnection } from "./ssh-connection-fields";

export type HostFingerprint = { fingerprint: string; algorithm: string };

export function sshAddress(connection: SshConnection) {
  return {
    host: connection.host.trim(),
    port: Number(connection.port),
    user: connection.user.trim(),
  };
}

export function inspectSshHost(connection: SshConnection, requestId?: string) {
  return invoke<HostFingerprint | null>("inspect_ssh_host", {
    ...sshAddress(connection),
    requestId,
  });
}

export function cancelRemoteBrowse(requestId: string | null) {
  if (requestId) {
    // Invalidating the UI request still protects its state if the app is already shutting down.
    void invoke("cancel_remote_browse", { requestId }).catch(() => undefined);
  }
}

export function trustSshHost(connection: SshConnection, key: HostFingerprint) {
  return invoke("trust_ssh_host", {
    ...sshAddress(connection),
    fingerprint: key.fingerprint,
  });
}

export function SshHostKey({
  connection,
  hostKey,
  onTrust,
  onCancel,
}: {
  connection: SshConnection;
  hostKey: HostFingerprint;
  onTrust: () => void;
  onCancel: () => void;
}) {
  const { host, port } = sshAddress(connection);
  return (
    <div className="space-y-2 rounded-lg border border-border bg-card p-4 text-sm">
      <p className="font-medium">
        Verify the host key for{" "}
        <span className="wrap-anywhere">
          {host}:{port}
        </span>
      </p>
      <p className="text-muted-foreground">
        Compare this fingerprint with one from your server administrator or
        console. Only trust it if they match.
      </p>
      <code className="block wrap-anywhere text-xs">
        {hostKey.algorithm} · {hostKey.fingerprint}
      </code>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" onClick={onTrust}>
          Fingerprint matches
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
