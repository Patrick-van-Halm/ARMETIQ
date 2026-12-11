import { invoke } from "@tauri-apps/api/core";
import { Plus } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { OptionSelect } from "@/components/option-select";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "../../components/ui/button";
import { InlineError } from "../../components/ui/inline-error";
import { errorText } from "../../engine/pi-events";
import {
  type Folders,
  RemoteFolderResults,
} from "../remote/remote-folder-results";
import type { StackMember, Target } from "./stack-members";

export type RemoteOption = { value: string; label: string; target: Target };

export function StackRemoteBrowser({
  remotes,
  initialChoice,
  onAdd,
  onNewSsh,
}: {
  remotes: RemoteOption[];
  initialChoice: string;
  onAdd: (member: StackMember) => void;
  onNewSsh: () => void;
}) {
  const [choice, setChoice] = useState(initialChoice);
  const remote = remotes.find(({ value }) => value === choice) ?? remotes[0];
  const [path, setPath] = useState("");
  const [listing, setListing] = useState<{
    folders: Folders;
    focus: boolean;
  } | null>(null);
  const [filter, setFilter] = useState("");
  // The home folder starts loading as soon as the browser mounts.
  const [pending, setPending] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);

  async function browse(
    folder: string,
    focus = true,
    target = remote?.target,
    name?: string,
  ) {
    if (!target) return;
    setPending(true);
    setError(null);
    await load(target, folder, focus, name);
  }

  async function load(
    target: Target,
    folder: string,
    focus: boolean,
    name?: string,
  ) {
    const id = ++request.current;
    try {
      // Saved connections were trusted when first connected through Open Remote.
      const folders = await invoke<Folders>(
        name ? "create_remote_folder" : "browse_remote_folders",
        { target, path: folder, name },
      );
      if (id !== request.current) return;
      setListing({ folders, focus });
      setPath(folders.path);
      setFilter("");
    } catch (failure) {
      if (id !== request.current) return;
      setError(
        errorText(
          failure,
          name
            ? "Could not create the remote folder."
            : "Could not reach this remote folder.",
        ),
      );
    } finally {
      if (id === request.current) setPending(false);
    }
  }

  const loadHome = useEffectEvent(() => {
    if (remote) void load(remote.target, "", false);
  });
  useEffect(() => loadHome(), []);

  function add() {
    const folder = path.trim();
    if (!remote) return;
    if (!folder.startsWith("/"))
      return setError("Enter an absolute path starting with a slash (/).");
    onAdd({ target: remote.target, path: folder });
  }

  return (
    <div className="space-y-3 rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap items-end gap-2">
        <div className="block min-w-40 flex-1 space-y-1">
          <Label htmlFor="stack-connection">Connection</Label>
          <OptionSelect
            id="stack-connection"
            value={remote?.value ?? ""}
            options={remotes}
            onValueChange={(value) => {
              const next = remotes.find((option) => option.value === value);
              setListing(null);
              setPath("");
              setChoice(value);
              void browse("", false, next?.target);
            }}
          />
        </div>
        <Button data-stack-new-ssh="" variant="ghost" onClick={onNewSsh}>
          <Plus aria-hidden="true" /> Connect SSH server…
        </Button>
      </div>
      <div className="block space-y-1">
        <Label htmlFor="stack-repository-path">Folder path</Label>
        <Input
          id="stack-repository-path"
          placeholder="/home/user/repository"
          value={path}
          autoComplete="off"
          spellCheck={false}
          aria-describedby="stack-repository-path-hint"
          readOnly={pending}
          onChange={(event) => {
            setError(null);
            setPath(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.ctrlKey && !event.metaKey) {
              event.preventDefault();
              if (!pending) void browse(path.trim());
            }
          }}
        />
        <p
          id="stack-repository-path-hint"
          className="text-xs text-muted-foreground"
        >
          Press Enter to go to a path, or pick a folder below.
        </p>
      </div>
      {pending && (
        <p role="status" className="text-sm text-muted-foreground">
          Connecting…
        </p>
      )}
      {error && <InlineError compact message={error} />}
      {listing && (
        <RemoteFolderResults
          folders={listing.folders}
          focus={listing.focus}
          pending={pending}
          filter={filter}
          onFilterChange={setFilter}
          browse={browse}
          createFolder={(parent, name) =>
            browse(parent, true, remote?.target, name)
          }
        />
      )}
      <div className="flex justify-end">
        <Button
          variant="outline"
          size="sm"
          disabled={pending || !path.trim()}
          onClick={add}
        >
          Add this folder
        </Button>
      </div>
    </div>
  );
}
