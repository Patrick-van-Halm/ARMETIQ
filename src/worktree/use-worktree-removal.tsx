import { useState } from "react";
import { useToast } from "../components/ui/toast";
import { canChangeSession } from "../engine/pi-workspace-state";
import type { usePiWorkspace } from "../engine/use-pi-workspace";
import { ForceRemovalDialog } from "./force-removal-dialog";
import type { WorktreeRemoval } from "./pi-worktrees";

type Confirmation = {
  target: WorktreeRemoval;
  clearConversations: boolean;
  mainRoot: string;
  group: boolean;
  message: string;
};

export function useWorktreeRemoval(pi: ReturnType<typeof usePiWorkspace>) {
  const toast = useToast();
  const [requests, setRequests] = useState<Confirmation[]>([]);
  const request = requests[0];
  const dismiss = () => setRequests((queue) => queue.slice(1));
  const { workspace } = pi.state;

  async function remove(
    target: WorktreeRemoval,
    clearConversations: boolean,
    force = false,
  ) {
    if (!workspace) return;
    const result = await pi.removeWorktree(target, {
      clearConversations,
      force,
    });
    if (result.status === "needsForce") {
      setRequests((queue) => [
        ...queue,
        {
          target,
          clearConversations,
          mainRoot: workspace.mainRoot,
          group: Boolean(workspace.stackName),
          message: result.message,
        },
      ]);
      return;
    }
    const message =
      result.status === "removed" ? result.warning : result.message;
    if (message)
      toast.show({
        id: `remove-worktree:${target.root}`,
        tone: "error",
        message: `${target.label}: ${message}`,
      });
  }

  const confirmation = request && (
    <ForceRemovalDialog
      key={request.target.root}
      title={
        request.group
          ? "Force delete worktree group?"
          : "Force delete worktree?"
      }
      label={request.target.label}
      message={request.message}
      disabled={
        !canChangeSession(pi.state) ||
        workspace?.mainRoot !== request.mainRoot ||
        workspace.root === request.target.root
      }
      onClose={dismiss}
      onConfirm={() => {
        dismiss();
        void remove(request.target, request.clearConversations, true);
      }}
    >
      {request.clearConversations && (
        <p>Saved sessions will also be permanently deleted.</p>
      )}
      {workspace?.mainRoot !== request.mainRoot && (
        <p>Return to the original workspace to retry deletion.</p>
      )}
    </ForceRemovalDialog>
  );
  return { remove, confirmation };
}
