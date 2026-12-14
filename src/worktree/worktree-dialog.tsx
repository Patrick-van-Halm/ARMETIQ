import { invoke } from "@tauri-apps/api/core";
import { Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import { Dialog, DialogContent, DialogTitle } from "../components/ui/dialog";
import { InlineError } from "../components/ui/inline-error";
import { Label } from "../components/ui/label";
import { ModalToaster } from "../components/ui/toast";
import { displayPath } from "../display-path";
import { errorText } from "../engine/pi-events";
import { canChangeSession } from "../engine/pi-workspace-state";
import type { usePiWorkspace } from "../engine/use-pi-workspace";
import type { WorktreeEdit, WorktreeRemoval } from "./pi-worktrees";
import {
  type MemberChoice,
  StackWorktreeMembers,
} from "./stack-worktree-members";
import { WorktreeNameFields } from "./worktree-name-fields";
import {
  useWorktreeDestination,
  WorktreeDetails,
  type WorktreePreview,
} from "./worktree-preview";
import { WorktreeRemovalSummary } from "./worktree-removal-summary";
import { branchPrefix, saveWorktreeLabel } from "./worktree-settings";

export function WorktreeDialog({
  pi,
  target,
  initialMember,
  onCreated,
  onClose,
}: {
  pi: ReturnType<typeof usePiWorkspace>;
  target: WorktreeEdit | WorktreeRemoval | undefined;
  initialMember?: string | undefined;
  onCreated?: (root: string) => void;
  onClose: () => void;
}) {
  // Editing can hand off to deletion without closing the dialog.
  const [current, setCurrent] = useState(target);
  const removal = current && "action" in current ? current : undefined;
  const edit = current && !("action" in current) ? current : undefined;
  const cleanup = removal?.action === "cleanup";
  const [workspace] = useState(() => pi.state.workspace);
  const stack = Boolean(workspace?.stackName);
  const kind = stack ? "worktree group" : "worktree";
  const removeLabel = cleanup ? "Clean up worktree" : `Delete ${kind}`;
  const branchReadOnly = stack && edit?.root === workspace?.root;
  const [choices, setChoices] = useState<MemberChoice[]>(() =>
    (workspace?.stackRepos ?? []).map((repository, index) => ({
      repository,
      index,
      base: "",
      included:
        !initialMember ||
        workspace?.stackMembers?.[index]?.label === initialMember,
    })),
  );
  const [prefix] = useState(() => {
    const configuredPrefix = branchPrefix();
    return !edit || edit.branch.startsWith(configuredPrefix)
      ? configuredPrefix
      : "";
  });
  const [name, setName] = useState(edit?.label ?? "");
  const [branch, setBranch] = useState(edit?.branch.slice(prefix.length) ?? "");
  const [error, setError] = useState<string | null>(null);
  const [clearConversations, setClearConversations] = useState(false);
  const [canForce, setCanForce] = useState(false);
  const [force, setForce] = useState(false);
  const [removalWarning, setRemovalWarning] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  // The opener still has focus on the first render; close() returns focus to it.
  const [opener] = useState(() =>
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null,
  );
  const destination = useWorktreeDestination(!current);
  const inspectionTarget = removal ?? edit?.removal;
  const [inspection, setInspection] = useState<
    { preview: WorktreePreview } | { error: string }
  >();
  const [attempt, setAttempt] = useState(0);
  const [closingSession, setClosingSession] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt explicitly retries this inspection.
  useEffect(() => {
    if (!inspectionTarget) return;
    let live = true;
    void invoke<WorktreePreview>("inspect_worktree", {
      root: inspectionTarget.root,
      cleanup: inspectionTarget.action === "cleanup",
    }).then(
      (preview) => {
        if (live) setInspection({ preview });
      },
      (error: unknown) => {
        if (live)
          setInspection({
            error: errorText(error, "Could not inspect the worktree."),
          });
      },
    );
    return () => {
      live = false;
    };
  }, [inspectionTarget, attempt]);
  const preview =
    inspection && "preview" in inspection ? inspection.preview : undefined;
  const pending = pi.state.operation === "worktree" || closingSession;
  const folderName = name.trim() || "(generated name)";
  const separator = destination?.includes("\\") ? "\\" : "/";
  const folderPreview = displayPath(
    destination ? `${destination}${separator}${folderName}` : folderName,
  );

  async function closeSession(checkout: string, id: string) {
    setError(null);
    setClosingSession(true);
    try {
      const failure = await pi.closeSavedSession(checkout, id);
      if (failure) setError(failure);
      setCanForce(false);
      setForce(false);
      setInspection(undefined);
      setAttempt((value) => value + 1);
    } catch (failure) {
      setError(errorText(failure, "Could not close the saved session."));
    } finally {
      setClosingSession(false);
    }
  }

  function titleFor(checkout: string, id: string) {
    const found = pi.state.checkouts.find(({ root }) => root === checkout);
    return found?.sessions.find((session) => session.id === id)?.title || id;
  }
  const branchValue = branch.trim() || (edit ? "" : name.trim());
  const members = choices.flatMap(({ included, index, base }) =>
    included ? [{ index, base: base.trim() }] : [],
  );
  const canSave =
    canChangeSession(pi.state) &&
    (!stack || Boolean(edit) || members.length > 0);

  function close() {
    onClose();
    requestAnimationFrame(() => {
      const next = opener?.isConnected
        ? opener
        : document.getElementById("new-worktree-button");
      next?.focus();
    });
  }

  async function save() {
    setError(null);
    const result = await pi.saveWorktree(
      {
        name,
        branch: branch.trim(),
        prefix,
        stackSelection:
          stack && workspace && !edit
            ? { checkout: workspace.root, members }
            : undefined,
      },
      edit,
    );
    if (result.error) {
      setError(result.error);
      return;
    }
    if (edit) saveWorktreeLabel(edit.root, name, edit.folder);
    if (!edit && onCreated && result.root) {
      onClose();
      onCreated(result.root);
    } else close();
  }

  async function remove() {
    if (!removal) return;
    setError(null);
    const result = await pi.removeWorktree(removal, {
      clearConversations,
      force,
    });
    if (result.status === "removed") {
      if (result.warning) setRemovalWarning(result.warning);
      else close();
      return;
    }
    if (result.status === "needsForce") setCanForce(true);
    setInspection(undefined);
    setAttempt((value) => value + 1);
    setError(result.message);
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) close();
      }}
    >
      <DialogContent
        showCloseButton={false}
        aria-labelledby="worktree-title"
        aria-describedby={
          removal && !removalWarning ? "worktree-removal-help" : undefined
        }
        className="block max-h-[85dvh] w-[min(29rem,calc(100%-2rem))] max-w-none overflow-auto rounded-xl border border-border bg-card p-6 text-card-foreground shadow-2xl shadow-black/50 ring-0 sm:max-w-none"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (input.current ?? cancel.current)?.focus();
        }}
        // close() returns focus itself, to the opener or the New worktree button.
        onCloseAutoFocus={(event) => event.preventDefault()}
        onInteractOutside={(event) => {
          const target = event.target;
          if (
            target instanceof Element &&
            target.closest("[data-sonner-toaster]")
          )
            event.preventDefault();
        }}
      >
        <DialogTitle id="worktree-title" className="mb-4 text-lg font-semibold">
          {removalWarning
            ? stack
              ? "Worktree group removed"
              : "Worktree removed"
            : removal
              ? cleanup
                ? "Clean up missing worktree?"
                : `Delete ${kind}?`
              : edit
                ? `Edit ${kind}`
                : `New ${kind}`}
        </DialogTitle>
        {removalWarning ? (
          <div className="space-y-4">
            <InlineError message={removalWarning} />
            <div className="flex justify-end">
              <Button variant="ghost" onClick={close}>
                Close
              </Button>
            </div>
          </div>
        ) : removal ? (
          <div className="space-y-4">
            <WorktreeRemovalSummary
              removal={removal}
              stack={stack}
              clearConversations={clearConversations}
              pending={pending}
              onClearConversationsChange={setClearConversations}
            />
            {!inspection && (
              <p role="status" className="text-sm text-muted-foreground">
                Inspecting worktree…
              </p>
            )}
            {inspection && "error" in inspection && (
              <div className="space-y-2">
                <InlineError message={inspection.error} />
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setInspection(undefined);
                    setAttempt((value) => value + 1);
                  }}
                >
                  Inspect again
                </Button>
              </div>
            )}
            {preview && (
              <WorktreeDetails
                preview={preview}
                root={removal.root}
                pending={pending}
                titleFor={titleFor}
                closeSession={closeSession}
              />
            )}
            {error && !canForce && <InlineError message={error} />}
            {canForce && (
              <div className="space-y-2 rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm">
                <p className="wrap-anywhere">{error}</p>
                <Label className="items-start font-normal">
                  <Checkbox
                    className="mt-0.5"
                    checked={force}
                    disabled={pending}
                    onCheckedChange={(checked) => setForce(checked === true)}
                  />
                  <span>
                    Delete anyway
                    <span className="block text-xs text-muted-foreground">
                      Permanently discards uncommitted changes and untracked or
                      ignored files in this folder.
                    </span>
                  </span>
                </Label>
              </div>
            )}
            <div className="flex flex-wrap items-center justify-end gap-2">
              <div
                role="status"
                className="mr-auto text-xs text-muted-foreground"
              >
                {pending &&
                  (cleanup ? "Cleaning up worktree…" : `Deleting ${kind}…`)}
              </div>
              <Button
                ref={cancel}
                variant="ghost"
                disabled={pending}
                onClick={close}
              >
                Cancel
              </Button>
              <Button
                variant="destructive"
                disabled={
                  pending ||
                  !preview ||
                  preview.blockers.length > 0 ||
                  !canChangeSession(pi.state) ||
                  (canForce && !force)
                }
                onClick={() => void remove()}
              >
                {force ? "Delete anyway" : removeLabel}
              </Button>
            </div>
          </div>
        ) : (
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (canSave) void save();
            }}
          >
            <WorktreeNameFields
              inputRef={input}
              stack={stack}
              editing={Boolean(edit)}
              editFolder={edit?.folder}
              name={name}
              branch={branch}
              prefix={prefix}
              branchValue={branchValue}
              branchReadOnly={branchReadOnly}
              pending={pending}
              onNameChange={setName}
              onBranchChange={setBranch}
            />
            {!edit && (
              <p className="text-sm text-muted-foreground">
                {stack ? "Group folder" : "Worktree folder"}:{" "}
                <code className="wrap-anywhere font-mono text-foreground">
                  {folderPreview}
                </code>
              </p>
            )}
            {edit && preview && (
              <WorktreeDetails
                preview={preview}
                root={edit.root}
                pending={pending}
                titleFor={titleFor}
              />
            )}
            {stack && !edit && (
              <StackWorktreeMembers
                choices={choices}
                pending={pending}
                onChange={(choice) =>
                  setChoices((current) =>
                    current.map((entry) =>
                      entry.index === choice.index ? choice : entry,
                    ),
                  )
                }
              />
            )}
            {error && <InlineError message={error} />}
            <div role="status" className="text-sm text-muted-foreground">
              {pending && (edit ? `Saving ${kind}…` : `Creating ${kind}…`)}
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              {edit?.removal && (
                <Button
                  variant="ghost"
                  className="mr-auto text-destructive hover:bg-destructive/10 hover:text-destructive"
                  disabled={pending}
                  onClick={() => {
                    setError(null);
                    setCurrent(edit.removal);
                    requestAnimationFrame(() => cancel.current?.focus());
                  }}
                >
                  <Trash2 aria-hidden="true" />
                  {edit.removal.action === "cleanup"
                    ? "Clean up worktree…"
                    : `Delete ${kind}…`}
                </Button>
              )}
              <Button variant="ghost" disabled={pending} onClick={close}>
                Cancel
              </Button>
              <Button type="submit" disabled={!canSave}>
                {edit ? "Save changes" : `Create ${kind}`}
              </Button>
            </div>
          </form>
        )}
        <ModalToaster />
      </DialogContent>
    </Dialog>
  );
}
