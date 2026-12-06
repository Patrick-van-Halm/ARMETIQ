/**
 * Drops Windows' extended-length prefix (`\\?\C:\…`, `\\?\UNC\server\…`) so
 * paths read normally. Display only: keep raw paths for IDs and native calls.
 */
export function folderName(path: string): string {
  return (
    path
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .pop() || path
  );
}

const sshFolder = /\\\\\?\\armetiq-ssh\\([^\\\s]+)((?:\\[^\\\r\n]*)*)/gi;

/** Whether a workspace path is an SSH folder, which has no Windows path. */
export function isSshFolder(path: string | undefined): boolean {
  return /^\\\\\?\\armetiq-ssh\\/i.test(path ?? "");
}

export type RemoteFolder = {
  kind: "ssh" | "wsl";
  /** `user@host:port` for SSH, the distribution for WSL. */
  connection: string;
  /** The Linux path on the remote machine. */
  path: string;
};

const sshRoot = /^\\\\\?\\armetiq-ssh\\([^\\]+)(.*)$/i;
const wslRoot = /^\\\\(?:\?\\UNC\\)?(?:wsl\.localhost|wsl\$)\\([^\\]+)(.*)$/i;

/** Splits an SSH or WSL folder into its connection and Linux path; `null` for local folders. */
export function remoteFolder(path: string): RemoteFolder | null {
  const ssh = sshRoot.exec(path);
  const wsl = ssh ? null : wslRoot.exec(path);
  const match = ssh ?? wsl;
  if (!match) return null;
  const [, connection = "", rest = ""] = match;
  const linux = rest.replaceAll("\\", "/").replace(/(.)\/$/, "$1");
  return {
    kind: ssh ? "ssh" : "wsl",
    connection,
    path: linux || "/",
  };
}

/** Shows Windows paths without the verbatim prefix, and SSH folders as `user@host:port:/path`. */
export function displayPath(text: string): string {
  return text
    .replace(
      sshFolder,
      (_path, account: string, rest: string) =>
        `${account}:${rest.replaceAll("\\", "/") || "/"}`,
    )
    .replace(/\\\\\?\\(UNC\\)?/gi, (_prefix, unc) => (unc ? "\\\\" : ""));
}
