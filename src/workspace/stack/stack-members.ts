import type { Workspace } from "../../engine/pi-events";
import { desktopPreferences } from "../../settings/desktop-preferences";
import { connectionId, connections } from "../remote/ssh-connections";

export type StackMember = {
  path: string;
  target:
    | { kind: "local" }
    | { kind: "wsl"; distro: string }
    | {
        kind: "ssh";
        host: string;
        port: number;
        user: string;
        key: string | null;
        stored_password: boolean;
      };
};

export type Stack = { id: string; name: string; members: StackMember[] };
export type Target = StackMember["target"];

export function lastStackMember(workspace: Workspace | null | undefined) {
  if (!workspace?.stackName) return null;
  const label = desktopPreferences.read(
    `armetiq:stack-member:${workspace.mainRoot}`,
  );
  return workspace.stackMembers?.some((member) => member.label === label)
    ? label
    : null;
}

export function rememberStackMember(
  workspace: Workspace | null | undefined,
  member: string | null,
) {
  if (!workspace?.stackName) return;
  desktopPreferences.write(
    `armetiq:stack-member:${workspace.mainRoot}`,
    member ?? "",
  );
}

export function sshOptions() {
  return connections().flatMap((entry) => {
    const { auth } = entry;
    const host = entry.host.trim();
    const user = entry.user.trim();
    const port = Number(entry.port);
    if (
      !host ||
      !user ||
      !/^\d+$/.test(entry.port) ||
      port < 1 ||
      port > 65535 ||
      (auth === "password" && !entry.stored)
    )
      return [];
    const target: Target = {
      kind: "ssh",
      host,
      port,
      user,
      key: auth === "key" ? entry.key || null : null,
      stored_password: auth === "password" && entry.stored,
    };
    const method = auth === "key" ? "Key" : "Saved password";
    return [
      {
        value: connectionId(entry),
        label: `${user}@${host}:${port} (${method})`,
        target,
      },
    ];
  });
}

export function targetLabel(target: Target) {
  if (target.kind === "local") return "Local";
  if (target.kind === "wsl") return `WSL · ${target.distro}`;
  return `SSH · ${target.user}@${target.host}:${target.port}`;
}

export function memberKey({ path, target }: StackMember) {
  // Git identity (including symlinks and linked checkouts) belongs to the backend.
  const { kind } = target;
  if (kind === "local") {
    // Git uses forward slashes even when the Windows folder picker doesn't.
    const windows = /^[a-z]:[\\/]|^\\\\/i.test(path);
    const local = windows ? path.replaceAll("\\", "/").toLowerCase() : path;
    return JSON.stringify([kind, local.replace(/\/+$/, "")]);
  }
  const normalized = path.replace(/\/+$/, "") || "/";
  if (kind === "wsl") return JSON.stringify([kind, target.distro, normalized]);
  const { host, port, user } = target;
  return JSON.stringify([kind, host.toLowerCase(), port, user, normalized]);
}
