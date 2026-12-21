import { invoke } from "@tauri-apps/api/core";
import { FolderPlus, Globe, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { Label } from "@/components/ui/label";
import { Button } from "../../components/ui/button";
import { InlineError } from "../../components/ui/inline-error";
import { Modal } from "../../components/ui/modal";
import { errorText } from "../../engine/pi-events";
import { ForceRemovalDialog } from "../../worktree/force-removal-dialog";
import { favoriteFolders, recentFolders } from "../recent-folders";
import { connectionId } from "../remote/ssh-connections";
import { displayPath, folderName } from "../workspace-sidebar";
import { StackCatalog } from "./stack-catalog";
import {
  memberKey,
  type Stack,
  type StackMember,
  sshOptions,
} from "./stack-members";
import { type RemoteOption, StackRemoteBrowser } from "./stack-remote-browser";
import { StackRepoList } from "./stack-repo-list";
import { StackSshDialog } from "./stack-ssh-dialog";

const maxRepos = 20;
const local = (path: string): StackMember => ({
  target: { kind: "local" },
  path: displayPath(path),
});

function automaticName(repos: StackMember[]) {
  return repos
    .map(({ path }) => folderName(path))
    .join(" + ")
    .slice(0, 80);
}

export function StackSetup({
  editing,
  onEdit,
  initialFolder,
  onClose,
  onOpen,
}: {
  editing: Stack | null;
  onEdit: (stack: Stack) => void;
  initialFolder: string | null;
  onClose: () => void;
  onOpen: (stack: Stack) => Promise<string | null>;
}) {
  const submitButton = useRef<HTMLButtonElement>(null);
  const [repos, setRepos] = useState(() => {
    const paths = [
      ...(initialFolder ? [initialFolder] : []),
      ...favoriteFolders(),
      ...recentFolders(),
    ];
    const members = new Map(
      paths.map(local).map((member) => [memberKey(member), member]),
    );
    if (!editing) return [...members.values()];
    for (const repo of editing.members) members.delete(memberKey(repo));
    return [...editing.members, ...members.values()];
  });
  const [selected, setSelected] = useState(
    () =>
      new Set(
        editing
          ? editing.members.map(memberKey)
          : initialFolder
            ? [memberKey(local(initialFolder))]
            : [],
      ),
  );
  const [name, setName] = useState("");
  const [distros, setDistros] = useState<string[] | null>(null);
  const [ssh, setSsh] = useState(sshOptions);
  const [sshDialog, setSshDialog] = useState(false);
  // A newly connected server remounts the browser with that connection chosen.
  const [preferredRemote, setPreferredRemote] = useState("");
  const [remoteOpen, setRemoteOpen] = useState(false);
  const [pending, setPending] = useState<"save" | "browse" | "open" | null>(
    null,
  );
  const [confirmation, setConfirmation] = useState<{
    members: StackMember[];
    message: string;
  } | null>(null);
  const [created, setCreated] = useState<Stack | null>(null);
  const [catalog, setCatalog] = useState(false);
  const [catalogBusy, setCatalogBusy] = useState(false);
  const [copied, setCopied] = useState<string>();
  const [error, setError] = useState<string | null>(null);
  const chosen = repos.filter((repo) => selected.has(memberKey(repo)));
  const unchanged =
    editing &&
    chosen.length === editing.members.length &&
    editing.members.every((repo) => selected.has(memberKey(repo)));
  const canSave = chosen.length >= 2 && !unchanged;
  const saveLabel = editing ? "Save changes" : "Create stack";
  const savingLabel = editing ? "Saving…" : "Creating…";
  const full = chosen.length >= maxRepos;
  const remotes: RemoteOption[] = [
    ...(distros ?? []).map((distro) => ({
      value: `wsl:${distro}`,
      label: `WSL · ${distro}`,
      target: { kind: "wsl", distro } as const,
    })),
    ...ssh.map(({ value, label, target }) => ({
      value,
      label: `SSH · ${label}`,
      target,
    })),
  ];

  useEffect(() => {
    let current = true;
    void invoke<string[]>("wsl_distributions").then(
      (names) => {
        if (current) setDistros(names);
      },
      () => {
        if (current) setDistros([]);
      },
    );
    return () => {
      current = false;
    };
  }, []);

  function addRepos(members: StackMember[]) {
    setError(null);
    const known = new Set(repos.map(memberKey));
    const added = members.filter((member) => !known.has(memberKey(member)));
    setRepos(editing ? [...repos, ...added] : [...added, ...repos]);
    const next = new Set(selected);
    for (const member of members) {
      if (next.size >= maxRepos) {
        setError(`A stack can have up to ${maxRepos} repositories.`);
        break;
      }
      next.add(memberKey(member));
    }
    setSelected(next);
  }

  function toggle(key: string) {
    setError(null);
    const next = new Set(selected);
    if (!next.delete(key)) next.add(key);
    setSelected(next);
  }

  async function browse(trigger: HTMLButtonElement) {
    if (pending) return;
    setPending("browse");
    setError(null);
    try {
      const paths = await invoke<string[]>("browse_workspace_folders");
      addRepos(paths.map(local));
    } catch (failure) {
      setError(errorText(failure, "Could not open the folder picker."));
    } finally {
      setPending(null);
      requestAnimationFrame(() => trigger.focus());
    }
  }

  // Disabling the form while it works drops keyboard focus, which would block a retry.
  function focusSubmit() {
    requestAnimationFrame(() => submitButton.current?.focus());
  }

  async function open(stack: Stack) {
    setPending("open");
    setError(null);
    try {
      const failure = await onOpen(stack);
      if (failure) {
        setError(failure);
        focusSubmit();
      }
    } catch (failure) {
      setError(errorText(failure, "Could not open the stack."));
      focusSubmit();
    } finally {
      setPending(null);
    }
  }

  async function submit(confirmedMembers?: StackMember[]) {
    if (pending || (confirmation && !confirmedMembers)) return;
    // A saved stack must not be saved again when only opening it failed.
    if (created) return open(created);
    if (!canSave) return;
    const members = confirmedMembers ?? chosen;
    setConfirmation(null);
    setPending("save");
    setError(null);
    try {
      const stack = editing
        ? await invoke<Stack | { status: "needsForce"; message: string }>(
            "update_stack",
            {
              id: editing.id,
              expectedMembers: editing.members,
              members,
              ...(confirmedMembers && { force: true }),
            },
          )
        : await invoke<Stack>("save_stack", {
            name: name.trim() || automaticName(chosen),
            members: chosen,
          });
      if ("status" in stack) {
        setConfirmation({ members, message: stack.message });
        setPending(null);
        return;
      }
      setCreated(stack);
      await open(stack);
    } catch (failure) {
      setError(errorText(failure, "Could not save the stack."));
      setPending(null);
      focusSubmit();
    }
  }

  return (
    <Modal
      title={
        editing
          ? "Edit repositories"
          : catalog
            ? "Manage saved stacks"
            : "New stack"
      }
      open
      onClose={onClose}
      closeDisabled={pending !== null || confirmation !== null || catalogBusy}
      initialFocus={
        editing
          ? "[data-stack-repo]"
          : '[data-stack-repo][data-state="unchecked"], [data-stack-browse]'
      }
      className="max-h-[min(40rem,calc(100dvh-2rem))] w-[min(32rem,calc(100vw-2rem))]"
    >
      {catalog ? (
        <>
          <StackCatalog
            onEdit={onEdit}
            onBusy={setCatalogBusy}
            onCopy={(stack) => {
              const keys = new Set(stack.members.map(memberKey));
              setRepos([
                ...stack.members,
                ...repos.filter((repo) => !keys.has(memberKey(repo))),
              ]);
              setSelected(keys);
              setError(null);
              setName(`${stack.name.slice(0, 73)} (copy)`);
              setCopied(stack.name);
              setCatalog(false);
            }}
          />
          <div className="shrink-0 border-t border-border p-3 sm:px-6">
            <Button
              variant="outline"
              disabled={catalogBusy}
              onClick={() => setCatalog(false)}
            >
              Back to new stack
            </Button>
          </div>
        </>
      ) : (
        // aislop-ignore-next-line jsx-a11y/no-noninteractive-element-interactions -- Ctrl+Enter submits from any field in the form
        <form
          className="flex min-h-0 flex-col"
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              void submit();
            }
          }}
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div className="min-h-0 flex-1 overflow-auto p-4 sm:p-6">
            {editing && (
              <div className="mb-4 space-y-1">
                <h3 className="break-words text-sm font-medium">
                  {editing.name}
                </h3>
                <p className="text-sm text-muted-foreground">
                  Saving with a repository unchecked removes only its stack
                  worktrees. Its original checkout and branches stay in place.
                </p>
              </div>
            )}
            {copied && (
              <p className="mb-3 text-sm text-muted-foreground">
                Copied repositories from {copied}. Creating this stack won’t
                change the original worktrees or conversations.
              </p>
            )}
            <fieldset
              disabled={pending !== null || created !== null}
              className="min-w-0 space-y-4"
            >
              <div className="space-y-2">
                <h3 className="text-sm font-medium">
                  Choose at least 2 repositories
                </h3>
                <StackRepoList
                  repos={repos}
                  selected={selected}
                  full={full}
                  onToggle={toggle}
                />
                <div className="flex flex-wrap gap-2">
                  <Button
                    data-stack-browse=""
                    variant="outline"
                    size="sm"
                    onClick={(event) => void browse(event.currentTarget)}
                  >
                    <FolderPlus aria-hidden="true" /> Add folders…
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-expanded={remoteOpen}
                    onClick={() => setRemoteOpen((open) => !open)}
                  >
                    <Globe aria-hidden="true" /> Add remote
                  </Button>
                </div>
              </div>

              {remoteOpen &&
                (distros && remotes.length ? (
                  <StackRemoteBrowser
                    key={preferredRemote}
                    remotes={remotes}
                    initialChoice={preferredRemote}
                    onAdd={(member) => addRepos([member])}
                    onNewSsh={() => setSshDialog(true)}
                  />
                ) : distros ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm text-muted-foreground">
                      No WSL or saved SSH connections yet.
                    </p>
                    <Button
                      data-stack-new-ssh=""
                      variant="outline"
                      size="sm"
                      onClick={() => setSshDialog(true)}
                    >
                      <Plus aria-hidden="true" /> Connect SSH server…
                    </Button>
                  </div>
                ) : (
                  <p role="status" className="text-sm text-muted-foreground">
                    Looking for WSL…
                  </p>
                ))}

              {!editing && (
                <div className="block space-y-1">
                  <Label htmlFor="stack-stack-name">Stack name</Label>
                  <Input
                    id="stack-stack-name"
                    value={name}
                    maxLength={80}
                    placeholder={
                      automaticName(chosen) || "Named after its repositories"
                    }
                    autoComplete="off"
                    onChange={(event) => {
                      setError(null);
                      setName(event.target.value);
                    }}
                  />
                </div>
              )}
            </fieldset>
          </div>
          <div className="shrink-0 space-y-2 border-t border-border p-3 sm:px-6">
            {error && <InlineError compact message={error} />}
            <span role="status" className="sr-only">
              {pending === "save"
                ? editing
                  ? "Saving changes…"
                  : "Creating stack…"
                : pending === "open"
                  ? "Opening stack…"
                  : ""}
            </span>
            <div className="flex items-center justify-between gap-3">
              {editing ? (
                <Button
                  variant="ghost"
                  disabled={pending !== null}
                  onClick={onClose}
                >
                  {created ? "Close" : "Cancel"}
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={pending !== null || !!created}
                  onClick={() => setCatalog(true)}
                >
                  Manage saved stacks
                </Button>
              )}
              <Button
                ref={submitButton}
                type="submit"
                aria-keyshortcuts="Control+Enter"
                disabled={pending !== null || (!created && !canSave)}
              >
                {pending === "save"
                  ? savingLabel
                  : pending === "open"
                    ? "Opening…"
                    : created
                      ? "Try opening again"
                      : saveLabel}
                <Kbd className="border-primary-foreground/20 bg-primary-foreground/10 text-current/70">
                  Ctrl+Enter
                </Kbd>
              </Button>
            </div>
          </div>
        </form>
      )}
      {confirmation && (
        <ForceRemovalDialog
          title="Force delete removed repositories’ worktrees?"
          message={confirmation.message}
          confirmLabel="Force delete worktrees"
          onClose={() => {
            setConfirmation(null);
            focusSubmit();
          }}
          onConfirm={() => void submit(confirmation.members)}
        />
      )}
      {sshDialog && (
        <StackSshDialog
          onClose={() => setSshDialog(false)}
          onConnected={(entry) => {
            setSsh(sshOptions());
            setPreferredRemote(connectionId(entry));
            setSshDialog(false);
          }}
        />
      )}
    </Modal>
  );
}
