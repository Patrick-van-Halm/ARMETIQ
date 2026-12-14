import { useToast } from "@/components/ui/toast";
import { remoteFolder } from "../../display-path";
import { openFileLink, type StackFileMember } from "../files/file-links";

const trimPath = (path: string) =>
  path.replaceAll("\\", "/").replace(/\/+$/, "");

function localRoot(path: string) {
  return trimPath(path)
    .replace(/^\/\/\?\/UNC\//i, "//")
    .replace(/^\/\/\?\//, "")
    .toLowerCase();
}

/** Scan targets use their own filesystem paths, not the stack's virtual file tree. */
export function graphSourceLink(
  { path, target }: { path: string; target: string },
  file: string,
  line: number,
  members?: readonly StackFileMember[],
) {
  let prefix = "";
  if (members) {
    const matches = members.filter(({ environment, root }) => {
      if (environment !== target) return false;
      const remote = remoteFolder(root);
      return remote
        ? trimPath(remote.path) === trimPath(path)
        : localRoot(root) === localRoot(path);
    });
    const [match, other] = matches;
    if (!match || other) return undefined;
    prefix = `${match.label}/`;
  }
  const relative = `${prefix}${file}`
    .split("/")
    .map(encodeURIComponent)
    .join("/");
  return `${relative}#L${line}`;
}

export function useOpenGraphSource() {
  const toast = useToast();
  return (href: string | undefined) => {
    const error = href
      ? openFileLink(href)
      : "Could not match this file to a repository in the workspace.";
    if (error)
      toast.show({ id: "graph-source", message: error, tone: "error" });
  };
}
