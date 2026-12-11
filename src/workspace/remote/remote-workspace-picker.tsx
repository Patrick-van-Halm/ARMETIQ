import { invoke } from "@tauri-apps/api/core";
import {
  type Dispatch,
  type SetStateAction,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { OptionSelect } from "@/components/option-select";
import { Checkbox } from "@/components/ui/checkbox";
import { ExtendingText } from "@/components/ui/extending-text";
import { HoverCard } from "@/components/ui/hover-card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "../../components/ui/button";
import { InlineError } from "../../components/ui/inline-error";

import { errorText } from "../../engine/pi-events";
import { GitInitPrompt, needsGitInit } from "../git-init-prompt";
import { type Folders, RemoteFolderResults } from "./remote-folder-results";

import {
  type SshConnection,
  SshConnectionFields,
} from "./ssh-connection-fields";
import { connectionId, connections, saveConnection } from "./ssh-connections";

export const emptyConnection: SshConnection = {
  host: "",
  port: "22",
  user: "",
  key: "",
  auth: "key",
  stored: false,
};

export function RemoteWorkspacePicker({
  kind,
  distros,
  open,
  draft,
  setDraft,
  selection,
  setSelection,
  onOpenFolder,
}: {
  kind: "wsl" | "ssh";
  distros: string[];
  open: boolean;
  draft: SshConnection;
  setDraft: Dispatch<SetStateAction<SshConnection>>;
  selection: string;
  setSelection: (selection: string) => void;
  onOpenFolder: (folder: string, initGit?: boolean) => Promise<string | null>;
}) {
  const [distro, setDistro] = useState(distros[0] ?? "");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(false);
  const [promptPassword, setPromptPassword] = useState(false);
  const [saved, setSaved] = useState(connections);
  const selected = saved.find((entry) => connectionId(entry) === selection);
  const connection = selected ?? draft;
  const useKey = connection.auth === "key";
  const storedPassword = Boolean(selected?.stored && !promptPassword);
  const [path, setPath] = useState("");
  const [listing, setListing] = useState<{
    folders: Folders;
    focus: boolean;
  } | null>(null);
  const [filter, setFilter] = useState("");
  const [tested, setTested] = useState(false);
  const [pending, setPending] = useState(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [gitInit, setGitInit] = useState<string | null>(null);
  const request = useRef(0);
  const section = useRef<HTMLElement>(null);
  const wasTested = useRef(false);
  const complete = Boolean(
    selection &&
      (useKey || storedPassword || password.length > 0) &&
      connection.host.trim() &&
      connection.user.trim() &&
      /^\d+$/.test(connection.port) &&
      Number(connection.port) > 0 &&
      Number(connection.port) <= 65535,
  );

  const loadWslHome = useEffectEvent(() => void run("", "initial"));
  useEffect(() => {
    if (kind === "wsl" && distro) loadWslHome();
  }, [kind, distro]);

  const openShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    void openFolder();
  });
  useEffect(() => {
    if (!open) return;
    document.addEventListener("keydown", openShortcut);
    return () => document.removeEventListener("keydown", openShortcut);
  }, [open]);

  const clearPassword = useEffectEvent(() => {
    reset();
    setPassword("");
  });
  useEffect(() => {
    // aislop-ignore-next-line react/set-state-in-effect -- clears the password when the dialog closes
    if (!open && !useKey) clearPassword();
  }, [open, useKey]);

  // The control that had focus unmounts when the SSH form and summary swap.
  useEffect(() => {
    if (tested === wasTested.current) return;
    wasTested.current = tested;
    section.current
      ?.querySelector<HTMLElement>(
        tested ? "#remote-folder-path" : "form input, form select",
      )
      ?.focus();
  }, [tested]);

  function reset() {
    request.current++;
    setPath("");
    setListing(null);
    setTested(false);
    setError(null);
    setGitInit(null);
    setPending(false);
  }

  async function run(
    folder: string,
    intent: "navigate" | "initial" | "test" = "navigate",
    name?: string,
  ) {
    const test = intent === "test";
    if (
      !open ||
      pending ||
      opening ||
      (kind === "ssh" && (!complete || (!test && !tested)))
    )
      return;
    const id = ++request.current;
    if (test) {
      setTested(false);
      setListing(null);
      setPath("");
    }
    const previouslyStored = saved.some(
      (entry) =>
        entry.stored && connectionId(entry) === connectionId(connection),
    );
    const rememberPassword =
      test && !useKey && !storedPassword && (remember || previouslyStored)
        ? remember
        : null;
    setPending(true);
    setError(null);
    setGitInit(null);
    const target =
      kind === "wsl"
        ? { kind, distro }
        : {
            kind,
            host: connection.host.trim(),
            port: Number(connection.port),
            user: connection.user.trim(),
            key: useKey ? connection.key || null : null,
            password: useKey || storedPassword ? null : password,
            stored_password: storedPassword,
            remember_password: rememberPassword,
            trust_new_host: test,
          };
    try {
      const result = await invoke<Folders>(
        name ? "create_remote_folder" : "browse_remote_folders",
        { target, path: folder, name },
      );
      if (test) {
        const entry = {
          ...connection,
          host: connection.host.trim(),
          port: String(Number(connection.port)),
          user: connection.user.trim(),
          key: useKey ? connection.key : "",
          stored: storedPassword || rememberPassword === true,
        };
        setSaved(saveConnection(entry));
      }
      if (id !== request.current) return;
      if (test) setTested(true);
      if (test && rememberPassword === true && selected) {
        setPromptPassword(false);
        setPassword("");
      }
      setListing({ folders: result, focus: intent === "navigate" });
      setPath(result.path);
      setFilter("");
    } catch (error) {
      if (id !== request.current) return;
      if (test && storedPassword) setPromptPassword(true);
      setError(
        errorText(
          error,
          name
            ? "Could not create the remote folder."
            : "Could not reach this remote folder.",
        ),
      );
    } finally {
      if (id === request.current) setPending(false);
    }
  }

  async function openFolder() {
    if (!listing || pending || opening || (kind === "ssh" && !tested)) return;
    const passwordSaved = saved.some(
      (entry) =>
        entry.stored && connectionId(entry) === connectionId(connection),
    );
    if (kind === "ssh" && !useKey && !storedPassword && !passwordSaved) {
      setError(
        "To open this folder, check Remember password and connect again. ARMETIQ signs in again for each session.",
      );
      return;
    }
    const linuxPath = listing.folders.path.replace(/\/$/, "");
    setOpening(true);
    setError(null);
    setGitInit(null);
    try {
      const folder =
        kind === "wsl"
          ? `\\\\wsl.localhost\\${distro}${linuxPath.replaceAll("/", "\\")}`
          : await invoke<string>("open_ssh_folder", {
              target: {
                kind,
                host: connection.host.trim(),
                port: Number(connection.port),
                user: connection.user.trim(),
                key: useKey ? connection.key || null : null,
                stored_password: !useKey,
              },
              path: listing.folders.path,
            });
      const failure = await onOpenFolder(folder);
      if (needsGitInit(failure)) setGitInit(folder);
      else if (failure) setError(failure);
    } catch (error) {
      setError(errorText(error, "Could not open this folder."));
    } finally {
      setOpening(false);
    }
  }

  async function initializeGit() {
    if (!gitInit || opening) return;
    setOpening(true);
    const failure = await onOpenFolder(gitInit, true);
    setGitInit(null);
    setError(failure);
    setOpening(false);
  }

  function change(field: "host" | "port" | "user" | "key", value: string) {
    reset();
    setPassword("");
    setDraft((current) => ({ ...current, [field]: value }));
  }

  async function browseKey() {
    reset();
    const id = request.current;
    try {
      const key = await invoke<string | null>("browse_ssh_key");
      if (key && id === request.current) {
        setDraft((current) => ({ ...current, key }));
      }
    } catch (error) {
      if (id === request.current)
        setError(errorText(error, "Could not choose a key file."));
    }
  }

  return (
    <section ref={section} aria-label="Remote folder" className="space-y-3">
      <p className="text-sm text-muted-foreground">
        {kind === "wsl"
          ? "Choose a folder in WSL. ARMETIQ runs the Pi engine inside Linux for it."
          : "Connect, then choose a folder. ARMETIQ runs the Pi engine on that machine."}
      </p>
      {kind === "wsl" ? (
        <div className="block space-y-1">
          <Label htmlFor="remote-distribution">Distribution</Label>
          <OptionSelect
            id="remote-distribution"
            value={distro}
            options={distros.map((name) => ({ value: name, label: name }))}
            onValueChange={(value) => {
              reset();
              setDistro(value);
            }}
          />
        </div>
      ) : tested ? (
        <div className="flex items-center gap-2 text-sm">
          <span role="status" className="shrink-0 text-success">
            Connected
          </span>
          <ExtendingText className="min-w-0 flex-1 font-mono text-xs text-muted-foreground">
            {connection.user}@{connection.host}:{connection.port}
          </ExtendingText>
          <Button variant="ghost" size="sm" disabled={pending} onClick={reset}>
            Change
          </Button>
        </div>
      ) : (
        <form
          aria-label="SSH connection"
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (complete && !pending) void run("", "test");
          }}
        >
          {saved.length > 0 && (
            <div className="block space-y-1">
              <Label htmlFor="remote-saved-connections">
                Saved connections
              </Label>
              <OptionSelect
                id="remote-saved-connections"
                value={selection}
                placeholder="Choose a connection"
                options={[
                  { value: "new", label: "New connection" },
                  ...saved.map((entry) => ({
                    value: connectionId(entry),
                    label: `${entry.user}@${entry.host}:${entry.port} (${entry.auth === "key" ? "Key" : "Password"})`,
                  })),
                ]}
                onValueChange={(value) => {
                  reset();
                  setSelection(value);
                  setDraft(emptyConnection);
                  setPassword("");
                  setRemember(false);
                  setPromptPassword(false);
                }}
              />
            </div>
          )}
          {selection === "new" && (
            <SshConnectionFields
              connection={draft}
              onChange={change}
              onBrowseKey={() => void browseKey()}
              onAuthChange={(checked) => {
                reset();
                setPassword("");
                setRemember(false);
                setDraft((current) => ({
                  ...current,
                  auth: checked ? "key" : "password",
                }));
              }}
            />
          )}
          {selection && !useKey && !storedPassword && (
            <div className="space-y-2">
              <div className="block space-y-1">
                <Label htmlFor="remote-ssh-password">SSH password</Label>
                <Input
                  id="remote-ssh-password"
                  type="password"
                  autoComplete="off"
                  value={password}
                  onChange={(event) => {
                    reset();
                    setPassword(event.target.value);
                  }}
                />
              </div>
              <div className="flex items-center gap-2">
                <Checkbox
                  id="remote-remember-password"
                  checked={remember}
                  onCheckedChange={(checked) => {
                    reset();
                    setRemember(checked === true);
                  }}
                />
                <Label
                  htmlFor="remote-remember-password"
                  className="font-normal"
                >
                  Remember password
                </Label>
              </div>
            </div>
          )}
          {selection && (
            <>
              <p className="text-xs text-muted-foreground">
                Connecting trusts a new server’s host key automatically. Only
                connect to servers you trust.
              </p>
              <div className="flex justify-end">
                <Button type="submit" disabled={!complete || pending}>
                  Connect
                </Button>
              </div>
            </>
          )}
        </form>
      )}
      {pending && (
        <p role="status" className="text-sm text-muted-foreground">
          Connecting…
        </p>
      )}
      {error && <InlineError message={error} />}
      {gitInit && (
        <GitInitPrompt
          busy={opening}
          onInit={() => void initializeGit()}
          onCancel={() => setGitInit(null)}
        />
      )}
      {(kind === "wsl" || tested) && (
        <form
          className="space-y-1"
          onSubmit={(event) => {
            event.preventDefault();
            if (!pending) void run(path);
          }}
        >
          <Label htmlFor="remote-folder-path">Folder path</Label>
          <Input
            id="remote-folder-path"
            value={path}
            placeholder="Home folder"
            aria-describedby="remote-folder-path-hint"
            readOnly={pending}
            onChange={(event) => setPath(event.target.value)}
          />
          <p
            id="remote-folder-path-hint"
            className="text-xs text-muted-foreground"
          >
            Press Enter to go to a path.
          </p>
        </form>
      )}
      {listing && (
        <RemoteFolderResults
          folders={listing.folders}
          focus={listing.focus}
          pending={pending || opening}
          filter={filter}
          onFilterChange={setFilter}
          browse={run}
          createFolder={(parent, name) => run(parent, "navigate", name)}
        />
      )}
      {(kind === "wsl" || tested) && listing && (
        <div className="flex items-center gap-3 border-t border-border pt-3">
          <p
            role="status"
            className="min-w-0 flex-1 text-xs text-muted-foreground"
          >
            {opening ? (
              <HoverCard content={listing.folders.path}>
                <span className="block truncate">{`Opening… The first time can take a minute while ARMETIQ sets up ${kind === "wsl" ? "WSL" : "the server"}.`}</span>
              </HoverCard>
            ) : (
              <ExtendingText className="font-mono">
                {listing.folders.path}
              </ExtendingText>
            )}
          </p>
          <HoverCard content="Open this folder (Ctrl+Enter)" align="end">
            <Button
              disabled={pending || opening}
              aria-keyshortcuts="Control+Enter"
              onClick={() => void openFolder()}
            >
              Open folder
            </Button>
          </HoverCard>
        </div>
      )}
    </section>
  );
}
