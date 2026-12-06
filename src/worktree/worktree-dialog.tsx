import { FolderX, GitBranch, MessageSquare, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import { Dialog, DialogContent, DialogTitle } from "../components/ui/dialog";
import { InlineError } from "../components/ui/inline-error";
import { Input } from "../components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "../components/ui/input-group";
import { Label } from "../components/ui/label";
import { ModalToaster } from "../components/ui/toast";
import { canChangeSession } from "../engine/pi-workspace-state";
import type { usePiWorkspace } from "../engine/use-pi-workspace";
import type { WorktreeEdit, WorktreeRemoval } from "./pi-worktrees";
import { branchPrefix, saveWorktreeLabel } from "./worktree-settings";

export function WorktreeDialog({
  pi,
  target,
  onClose,
}: {
  pi: ReturnType<typeof usePiWorkspace>;
  target: WorktreeEdit | WorktreeRemoval | undefined;
  onClose: () => void;
}) {
  // Editing can hand off to deletion without closing the dialog.
  const [current, setCurrent] = useState(target);
  const removal = current && "action" in current ? current : undefined;
  const edit = current && !("action" in current) ? current : undefined;
  const cleanup = removal?.action === "cleanup";
  const removeLabel = cleanup ? "Clean up worktree" : "Delete worktree";
  const sessionCount = removal?.sessions;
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
  const pending = pi.state.operation === "worktree";
  const branchValue = branch.trim() || (edit ? "" : name.trim());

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
      { name, branch: branch.trim(), prefix },
      edit,
    );
    if (result.error) {
      setError(result.error);
      return;
    }
    if (edit) saveWorktreeLabel(edit.root, name, edit.folder);
    close();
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
            ? "Worktree removed"
            : removal
              ? cleanup
                ? "Clean up missing worktree?"
                : "Delete worktree?"
              : edit
                ? "Edit worktree"
                : "New worktree"}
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
            <div id="worktree-removal-help" className="space-y-3 text-sm">
              <p className="wrap-anywhere">
                <strong className="font-medium">{removal.label}</strong>
                <span className="mt-0.5 block font-mono text-xs text-muted-foreground">
                  {removal.path}
                </span>
              </p>
              <ul className="space-y-1.5 text-muted-foreground">
                <li className="flex gap-2">
                  <FolderX
                    aria-hidden="true"
                    className="mt-0.5 size-4 shrink-0"
                  />
                  {cleanup
                    ? "The folder is already gone. This removes it from Git and the sidebar."
                    : "Deletes the worktree folder from disk."}
                </li>
                {removal.branch && (
                  <li className="flex gap-2">
                    <GitBranch
                      aria-hidden="true"
                      className="mt-0.5 size-4 shrink-0"
                    />
                    <span className="min-w-0 wrap-anywhere">
                      Keeps the branch{" "}
                      <code className="font-mono text-foreground">
                        {removal.branch}
                      </code>
                      .
                    </span>
                  </li>
                )}
                <li className="flex gap-2">
                  <MessageSquare
                    aria-hidden="true"
                    className="mt-0.5 size-4 shrink-0"
                  />
                  {sessionCount === 0
                    ? "Has no saved sessions."
                    : clearConversations
                      ? `Permanently deletes ${sessionCount === undefined ? "its" : sessionCount} saved ${sessionCount === 1 ? "session" : "sessions"}.`
                      : `Keeps ${sessionCount === undefined ? "its" : sessionCount} saved ${sessionCount === 1 ? "session" : "sessions"} in Archived.`}
                </li>
              </ul>
            </div>
            {sessionCount !== 0 && (
              <Label className="font-normal">
                <Checkbox
                  checked={clearConversations}
                  disabled={pending}
                  onCheckedChange={(checked) =>
                    setClearConversations(checked === true)
                  }
                />
                Delete the sessions permanently instead
              </Label>
            )}
            {error && !canForce && <InlineError message={error} />}
            {canForce && (
              <div className="space-y-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">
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
                  (cleanup ? "Cleaning up worktree…" : "Deleting worktree…")}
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
                disabled={!canChangeSession(pi.state) || (canForce && !force)}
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
              if (canChangeSession(pi.state)) void save();
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor="worktree-name">Worktree name</Label>
              <Input
                ref={input}
                id="worktree-name"
                value={name}
                maxLength={48}
                placeholder={edit?.folder ?? "e.g. login-fix"}
                autoComplete="off"
                spellCheck={false}
                aria-describedby="worktree-name-help"
                readOnly={pending}
                onChange={(event) => setName(event.target.value)}
              />
              <p
                id="worktree-name-help"
                className="text-sm text-muted-foreground"
              >
                {edit
                  ? "Changes the sidebar name. The folder and sessions stay in place."
                  : "Names the folder. Leave blank to generate a name."}
              </p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="worktree-branch">Branch name</Label>
              <InputGroup>
                {prefix && (
                  <InputGroupAddon
                    title={prefix}
                    className="max-w-[45%] font-mono text-xs"
                  >
                    <span className="truncate">{prefix}</span>
                  </InputGroupAddon>
                )}
                <InputGroupInput
                  id="worktree-branch"
                  value={branch}
                  required={Boolean(edit)}
                  maxLength={255}
                  placeholder={
                    edit ? undefined : name.trim() || "Same as worktree"
                  }
                  autoComplete="off"
                  spellCheck={false}
                  aria-describedby="worktree-branch-help"
                  readOnly={pending}
                  onChange={(event) => setBranch(event.target.value)}
                />
              </InputGroup>
              <p
                id="worktree-branch-help"
                className="text-sm wrap-anywhere text-muted-foreground"
              >
                {branchValue ? (
                  <>
                    Full branch:{" "}
                    <code className="font-mono text-foreground">
                      {prefix}
                      {branchValue}
                    </code>
                  </>
                ) : edit ? (
                  "Enter a branch name."
                ) : (
                  "Uses the worktree name."
                )}
              </p>
            </div>
            {error && <InlineError message={error} />}
            <div role="status" className="text-sm text-muted-foreground">
              {pending && (edit ? "Saving worktree…" : "Creating worktree…")}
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
                    : "Delete worktree…"}
                </Button>
              )}
              <Button variant="ghost" disabled={pending} onClick={close}>
                Cancel
              </Button>
              <Button type="submit" disabled={!canChangeSession(pi.state)}>
                {edit ? "Save changes" : "Create worktree"}
              </Button>
            </div>
          </form>
        )}
        <ModalToaster />
      </DialogContent>
    </Dialog>
  );
}
