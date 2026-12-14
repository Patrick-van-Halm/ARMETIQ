import { useState } from "react";
import { errorText } from "../engine/pi-events";
import { canChangeSession } from "../engine/pi-workspace-state";
import type { usePiWorkspace } from "../engine/use-pi-workspace";
import { branchPrefix } from "../worktree/worktree-settings";
import { issueVersion, type ValidationSession } from "./issue-validation";
import type { TodoScope } from "./todo-capture";
import type { LaunchKind } from "./todo-row";
import type { TodoSession } from "./todo-sessions";
import { type Todo, todoPrompt, updateTodos as update } from "./todo-store";

export function useTodoLaunch(
  pi: ReturnType<typeof usePiWorkspace>,
  stackMember: string | null,
  isVisible: (todo: Todo) => boolean,
  onLaunched: () => void,
) {
  const { workspace } = pi.state;
  const [groupTodo, setGroupTodo] = useState<Todo>();
  const [launching, setLaunching] = useState<"session" | "worktree" | null>(
    null,
  );
  const [retry, setRetry] = useState<{
    id: string;
    mainRoot: string;
    root: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const canLaunch = Boolean(
    workspace && canChangeSession(pi.state) && !launching,
  );

  async function openLinkedSession(session: TodoSession) {
    if (!canLaunch || session.mainRoot !== workspace?.mainRoot) return;
    setError(null);
    setLaunching("session");
    try {
      if (await pi.startSession(session.id, session.root)) onLaunched();
      else setError("Could not open the linked session.");
    } catch (cause) {
      setError(errorText(cause, "Could not open the linked session."));
    } finally {
      setLaunching(null);
    }
  }

  function issueMember(todo: Todo) {
    if (!todo.issue) return stackMember ?? undefined;
    const matches = workspace?.stackMembers?.filter(
      (member) => member.path === todo.issue?.source.root,
    );
    return matches?.length === 1 ? matches[0]?.label : undefined;
  }

  async function prepareWorktree(
    id: string,
    scope: TodoScope,
    selectedRoot: string | undefined,
  ) {
    if (selectedRoot !== undefined) {
      setRetry({ id, mainRoot: scope.mainRoot, root: selectedRoot });
      return selectedRoot;
    }
    const result = await pi.saveWorktree({
      name: "",
      branch: "",
      prefix: branchPrefix(),
    });
    if (!result.root) {
      setError(result.error ?? "Could not create the worktree.");
      return undefined;
    }
    setRetry({ id, mainRoot: scope.root, root: result.root });
    return result.root;
  }

  async function launch(todo: Todo, kind: LaunchKind, created?: string) {
    if (!workspace || !canLaunch || !isVisible(todo)) return;
    const worktree = kind === "worktree";
    const validationIssue = kind === "validate" ? todo.issue : undefined;
    const member = !worktree && todo.issue ? issueMember(todo) : undefined;
    if (validationIssue && workspace.stackName && !member) {
      setError(
        "Sync issues in this checkout before validating this repository.",
      );
      return;
    }
    setError(null);
    const existing =
      retry?.id === todo.id && retry.mainRoot === workspace.mainRoot
        ? retry.root
        : undefined;
    if (worktree && workspace.stackName && !created && !existing) {
      setGroupTodo(todo);
      return;
    }
    setLaunching(worktree ? "worktree" : "session");
    let root =
      workspace.stackName || todo.scope || validationIssue
        ? workspace.root
        : workspace.mainRoot;
    try {
      if (worktree) {
        const prepared = await prepareWorktree(
          todo.id,
          { mainRoot: workspace.mainRoot, root },
          created || existing ? (created ?? existing ?? root) : undefined,
        );
        if (prepared === undefined) return;
        root = prepared;
      }
      // Fill a new session's composer so the user can edit, pick a model and send.
      const processId = await (validationIssue
        ? pi.startSession(undefined, root)
        : pi.newSession(root));
      if (!processId) {
        setError(
          worktree
            ? "Worktree created, but the session did not start. Try again."
            : "Could not start a session. Try again.",
        );
        return;
      }
      setRetry(null);
      const started = pi.readState();
      const sessionId =
        started.session?.processId === processId
          ? started.session.id
          : undefined;
      const checkout = validationIssue
        ? member
          ? validationIssue.source.root
          : root
        : undefined;
      if (validationIssue && sessionId && checkout) {
        const validationSession: ValidationSession = {
          sessionId,
          mainRoot: workspace.mainRoot,
          root,
          checkout,
          branch: started.workspace?.branch ?? null,
          issueVersion: issueVersion(validationIssue),
        };
        update((current) =>
          current.map((item) =>
            item.id === todo.id ? { ...item, validationSession } : item,
          ),
        );
      }
      const prompt = todoPrompt(todo, checkout);
      pi.setDraft(member ? `Repository: ${member}\n\n${prompt}` : prompt);
      requestAnimationFrame(() => document.getElementById("prompt")?.focus());
      onLaunched();
    } finally {
      setLaunching(null);
    }
  }

  async function openEvidence(session: ValidationSession) {
    if (!canLaunch || session.mainRoot !== workspace?.mainRoot) return;
    setError(null);
    setLaunching("session");
    try {
      if (await pi.startSession(session.sessionId, session.root)) onLaunched();
      else setError("Could not open the saved validation session.");
    } finally {
      setLaunching(null);
    }
  }

  return {
    launching,
    retry,
    error,
    canLaunch,
    groupTodo,
    setGroupTodo,
    issueMember,
    launch,
    openEvidence,
    openLinkedSession,
  };
}
