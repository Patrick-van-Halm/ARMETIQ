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
import { ExtendingText } from "@/components/ui/extending-text";
import { Label } from "@/components/ui/label";
import { Button } from "../../components/ui/button";
import { InlineError } from "../../components/ui/inline-error";

import { errorText } from "../../engine/pi-events";
import { desktopPreferences } from "../../settings/desktop-preferences";
import { GitInitPrompt, needsGitInit } from "../git-init-prompt";
import { RemoteFolderPathForm } from "./remote-folder-path-form";
import { type Folders, RemoteFolderResults } from "./remote-folder-results";
import { RemoteOpenBar } from "./remote-open-bar";
import { isConnectionComplete, sshTarget } from "./remote-targets";
import { SavedConnectionSelect } from "./saved-connection-select";
import {
  type SshConnection,
  SshConnectionFields,
} from "./ssh-connection-fields";
import {
  connectionId,
  connections,
  removeConnection,
  saveConnection,
} from "./ssh-connections";
import {
  cancelRemoteBrowse,
  type HostFingerprint,
  inspectSshHost,
  SshHostKey,
  sshAddress,
  trustSshHost,
} from "./ssh-host-key";
import { SshPasswordFields } from "./ssh-password-fields";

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
  selection: suppliedSelection,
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
  const [distro, setDistro] = useState(() => {
    const last = desktopPreferences.read("armetiq:last-wsl-distro");
    return distros.find((name) => name === last) ?? distros[0] ?? "";
  });
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(false);
  const [promptPassword, setPromptPassword] = useState(false);
  const [saved, setSaved] = useState(connections);
  const recent = saved[0];
  const selection =
    suppliedSelection || (recent ? connectionId(recent) : "new");
  const [hostKey, setHostKey] = useState<HostFingerprint | null>(null);
  const [forget, setForget] = useState(false);
  const [progress, setProgress] = useState<string>();
  const [canCancel, setCanCancel] = useState(false);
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
  const [retryPath, setRetryPath] = useState<string>();
  const [gitInit, setGitInit] = useState<string | null>(null);
  const request = useRef(0);
  const cancellableRequest = useRef<string | null>(null);
  useEffect(
    () => () => {
      request.current++;
      cancelRemoteBrowse(cancellableRequest.current);
    },
    [],
  );
  const section = useRef<HTMLElement>(null);
  const wasTested = useRef(false);
  const complete =
    Boolean(selection) &&
    isConnectionComplete(connection, storedPassword || password.length > 0);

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
    if (!open) clearPassword();
  }, [open]);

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
    cancelRequest();
    setPath("");
    setListing(null);
    setTested(false);
    setError(null);
    setGitInit(null);
    setHostKey(null);
    setForget(false);
    setPending(false);
  }

  async function run(
    folder: string,
    intent: "navigate" | "initial" | "test" = "navigate",
    name?: string,
    acceptedKey?: HostFingerprint,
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
    const requestId = name ? undefined : crypto.randomUUID();
    cancellableRequest.current = requestId ?? null;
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
    setRetryPath(undefined);
    setCanCancel(!name && !acceptedKey);
    setError(null);
    setHostKey(null);
    setGitInit(null);
    setProgress(
      test
        ? "Checking SSH host identity…"
        : name
          ? "Creating remote folder…"
          : "Loading remote folders…",
    );
    const target =
      kind === "wsl"
        ? { kind, distro }
        : sshTarget(connection, {
            password: useKey || storedPassword ? null : password,
            stored_password: storedPassword,
            remember_password: rememberPassword,
          });
    try {
      if (test) {
        if (acceptedKey) await trustSshHost(connection, acceptedKey);
        else {
          const key = await inspectSshHost(connection, requestId);
          if (id !== request.current) return;
          if (key) {
            setHostKey(key);
            return;
          }
        }
        if (id !== request.current) return;
        setProgress("Signing in to SSH…");
        setCanCancel(true);
      }
      const result = await invoke<Folders>(
        name ? "create_remote_folder" : "browse_remote_folders",
        { target, path: folder, name, requestId },
      );
      if (id !== request.current) return;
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
        setSelection(connectionId(entry));
      } else if (kind === "wsl") {
        desktopPreferences.write("armetiq:last-wsl-distro", distro);
      }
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
      if (!name && !test) setRetryPath(folder);
      if (test && storedPassword && /password|vault/i.test(String(error)))
        setPromptPassword(true);
      setError(
        errorText(
          error,
          name
            ? "Could not create the remote folder."
            : "Could not reach this remote folder.",
        ),
      );
    } finally {
      if (id === request.current) {
        cancellableRequest.current = null;
        setPending(false);
      }
    }
  }

  function cancelRequest() {
    request.current++;
    cancelRemoteBrowse(cancellableRequest.current);
    cancellableRequest.current = null;
    setPending(false);
    setError(null);
  }

  async function forgetConnection(entry: SshConnection) {
    setPending(true);
    setCanCancel(false);
    setProgress("Removing saved connection…");
    setError(null);
    try {
      if (entry.stored) await invoke("forget_ssh_password", sshAddress(entry));
      setSaved(removeConnection(entry));
      setSelection("new");
      setDraft(emptyConnection);
      setPassword("");
      setPromptPassword(false);
      setForget(false);
    } catch (failure) {
      setError(errorText(failure, "Could not remove the saved connection."));
    } finally {
      setPending(false);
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
    setRetryPath(undefined);
    setError(null);
    setGitInit(null);
    try {
      const folder =
        kind === "wsl"
          ? `\\\\wsl.localhost\\${distro}${linuxPath.replaceAll("/", "\\")}`
          : await invoke<string>("open_ssh_folder", {
              target: sshTarget(connection, { stored_password: !useKey }),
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

  const location =
    kind === "wsl"
      ? `WSL · ${distro}`
      : `SSH · ${connection.user}@${connection.host}:${connection.port}`;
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
            disabled={pending || opening}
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
            SSH connected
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
            <SavedConnectionSelect
              saved={saved}
              selection={selection}
              selected={selected}
              forget={forget}
              pending={pending}
              onSelect={(value) => {
                reset();
                setSelection(value);
                setDraft(emptyConnection);
                setPassword("");
                setRemember(false);
                setPromptPassword(false);
              }}
              onEdit={(entry) => {
                reset();
                setDraft({ ...entry, stored: false });
                setSelection("new");
                setPassword("");
              }}
              onAskForget={() => setForget(true)}
              onForget={(entry) => void forgetConnection(entry)}
              onCancelForget={() => setForget(false)}
            />
          )}
          {selection === "new" && (
            <fieldset disabled={pending}>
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
            </fieldset>
          )}
          {selection && !useKey && !storedPassword && (
            <SshPasswordFields
              password={password}
              remember={remember}
              pending={pending}
              onPasswordChange={(value) => {
                reset();
                setPassword(value);
              }}
              onRememberChange={(value) => {
                reset();
                setRemember(value);
              }}
            />
          )}
          {selection && (
            <>
              {hostKey && (
                <SshHostKey
                  connection={connection}
                  hostKey={hostKey}
                  onTrust={() => void run("", "test", undefined, hostKey)}
                  onCancel={() => setHostKey(null)}
                />
              )}
              <div className="flex justify-end">
                <Button
                  type="submit"
                  disabled={!complete || pending || hostKey !== null}
                >
                  Connect
                </Button>
              </div>
            </>
          )}
        </form>
      )}
      {(pending || opening) && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="status" className="text-sm text-muted-foreground">
            {opening ? "Opening remote workspace…" : progress}{" "}
            <span className="wrap-anywhere">{location}</span>
          </p>
          {pending && canCancel && (
            <Button variant="outline" size="sm" onClick={cancelRequest}>
              Cancel request
            </Button>
          )}
        </div>
      )}
      {error && (
        <InlineError
          message={error}
          detail={`${location}${(retryPath ?? path) ? ` · ${retryPath ?? path}` : ""}`}
          action={
            retryPath === undefined
              ? undefined
              : {
                  label: "Retry listing",
                  onClick: () => void run(retryPath),
                  disabled: pending || opening,
                }
          }
        />
      )}
      {gitInit && (
        <GitInitPrompt
          busy={opening}
          onInit={() => void initializeGit()}
          onCancel={() => setGitInit(null)}
        />
      )}
      {(kind === "wsl" || tested) && (
        <RemoteFolderPathForm
          path={path}
          pending={pending}
          onChange={setPath}
          onSubmit={() => void run(path)}
        />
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
        <RemoteOpenBar
          kind={kind}
          path={listing.folders.path}
          opening={opening}
          disabled={pending || opening}
          onOpen={() => void openFolder()}
        />
      )}
    </section>
  );
}
