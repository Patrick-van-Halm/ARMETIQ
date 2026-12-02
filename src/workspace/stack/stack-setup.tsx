import { invoke } from "@tauri-apps/api/core";
import { FolderPlus, Globe } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { OptionSelect } from "@/components/option-select";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { Label } from "@/components/ui/label";
import { Button } from "../../components/ui/button";
import { InlineError } from "../../components/ui/inline-error";
import { Modal } from "../../components/ui/modal";
import { errorText } from "../../engine/pi-events";
import { favoriteFolders, recentFolders } from "../recent-folders";
import { displayPath, folderName } from "../workspace-sidebar";
import {
  memberKey,
  type Stack,
  type StackMember,
  sshOptions,
  type Target,
} from "./stack-members";
import { StackRepoList } from "./stack-repo-list";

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
  initialFolder,
  onClose,
  onOpen,
}: {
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
    return [...members.values()];
  });
  const [selected, setSelected] = useState(
    () =>
      new Set(
        initialFolder ? [memberKey(local(initialFolder))] : ([] as string[]),
      ),
  );
  const [name, setName] = useState("");
  const [distros, setDistros] = useState<string[] | null>(null);
  const [ssh] = useState(sshOptions);
  const [remoteOpen, setRemoteOpen] = useState(false);
  const [remoteChoice, setRemoteChoice] = useState("");
  const [remotePath, setRemotePath] = useState("");
  const [pending, setPending] = useState<"save" | "browse" | "open" | null>(
    null,
  );
  const [created, setCreated] = useState<Stack | null>(null);
  const [error, setError] = useState<string | null>(null);
  const chosen = repos.filter((repo) => selected.has(memberKey(repo)));
  const full = chosen.length >= maxRepos;
  const remotes: { value: string; label: string; target: Target }[] = [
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
  const remote =
    remotes.find(({ value }) => value === remoteChoice) ?? remotes[0];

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
    setRepos([...added, ...repos]);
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

  function addRemote() {
    const path = remotePath.trim();
    if (!remote) return;
    if (!path.startsWith("/"))
      return setError("Enter an absolute path starting with a slash (/).");
    addRepos([{ target: remote.target, path }]);
    setRemotePath("");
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

  async function submit() {
    if (pending) return;
    // A saved stack must not be saved again when only opening it failed.
    if (created) return open(created);
    if (chosen.length < 2) return;
    setPending("save");
    setError(null);
    try {
      const stack = await invoke<Stack>("save_stack", {
        name: name.trim() || automaticName(chosen),
        members: chosen,
      });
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
      title="New stack"
      open
      onClose={onClose}
      closeDisabled={pending !== null}
      initialFocus='[data-stack-repo][data-state="unchecked"], [data-stack-browse]'
      className="max-h-[min(40rem,calc(100dvh-2rem))] w-[min(32rem,calc(100vw-2rem))]"
    >
      {/* aislop-ignore-next-line jsx-a11y/no-noninteractive-element-interactions -- Ctrl+Enter submits from any field in the form */}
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
              (remotes.length ? (
                <div className="flex flex-wrap items-end gap-2">
                  <div className="block min-w-40 flex-1 space-y-1">
                    <Label htmlFor="stack-connection">Connection</Label>
                    <OptionSelect
                      id="stack-connection"
                      value={remote?.value ?? ""}
                      options={remotes}
                      onValueChange={setRemoteChoice}
                    />
                  </div>
                  <div className="block min-w-40 flex-1 space-y-1">
                    <Label htmlFor="stack-repository-path">
                      Repository path
                    </Label>
                    <Input
                      id="stack-repository-path"
                      placeholder="/home/user/repository"
                      value={remotePath}
                      autoComplete="off"
                      spellCheck={false}
                      onChange={(event) => {
                        setError(null);
                        setRemotePath(event.target.value);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && !event.ctrlKey) {
                          event.preventDefault();
                          addRemote();
                        }
                      }}
                    />
                  </div>
                  <Button
                    variant="outline"
                    disabled={!remotePath.trim()}
                    onClick={addRemote}
                  >
                    Add
                  </Button>
                </div>
              ) : (
                <p role="status" className="text-sm text-muted-foreground">
                  {distros
                    ? "No remote connections yet. Connect one through Open Remote first."
                    : "Looking for WSL…"}
                </p>
              ))}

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
          </fieldset>
        </div>
        <div className="shrink-0 space-y-2 border-t border-border p-3 sm:px-6">
          {error && <InlineError compact message={error} />}
          <span role="status" className="sr-only">
            {pending === "save"
              ? "Creating stack…"
              : pending === "open"
                ? "Opening stack…"
                : ""}
          </span>
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs text-muted-foreground">
              {chosen.length} selected
            </span>
            <Button
              ref={submitButton}
              type="submit"
              aria-keyshortcuts="Control+Enter"
              disabled={pending !== null || (!created && chosen.length < 2)}
            >
              {pending === "save"
                ? "Creating…"
                : pending === "open"
                  ? "Opening…"
                  : created
                    ? "Try opening again"
                    : "Create stack"}
              <Kbd className="border-primary-foreground/20 bg-primary-foreground/10 text-current/70">
                Ctrl+Enter
              </Kbd>
            </Button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
