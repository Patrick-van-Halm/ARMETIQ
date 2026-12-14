import { invoke } from "@tauri-apps/api/core";
import { useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "../../components/ui/button";
import { InlineError } from "../../components/ui/inline-error";
import { Modal } from "../../components/ui/modal";
import { errorText } from "../../engine/pi-events";
import { emptyConnection } from "../remote/remote-workspace-picker";
import {
  type SshConnection,
  SshConnectionFields,
} from "../remote/ssh-connection-fields";
import { saveConnection } from "../remote/ssh-connections";
import {
  cancelRemoteBrowse,
  type HostFingerprint,
  inspectSshHost,
  SshHostKey,
  trustSshHost,
} from "../remote/ssh-host-key";

/** Layered over stack setup: connects to a new SSH server and saves it for stacks. */
export function StackSshDialog({
  onClose,
  onConnected,
}: {
  onClose: () => void;
  onConnected: (entry: SshConnection) => void;
}) {
  const submitButton = useRef<HTMLButtonElement>(null);
  const connected = useRef(false);
  const request = useRef<string | null>(null);
  const [draft, setDraft] = useState(emptyConnection);
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [stage, setStage] = useState<"inspect" | "trust" | "sign-in">(
    "inspect",
  );
  const [hostKey, setHostKey] = useState<HostFingerprint | null>(null);
  const [error, setError] = useState<string | null>(null);
  const useKey = draft.auth === "key";
  const port = Number(draft.port);
  const complete = Boolean(
    draft.host.trim() &&
      draft.user.trim() &&
      /^\d+$/.test(draft.port) &&
      port > 0 &&
      port <= 65535 &&
      (useKey || password),
  );

  async function connect(acceptedKey?: HostFingerprint) {
    if (!complete || pending) return;
    const requestId = crypto.randomUUID();
    request.current = requestId;
    setStage(acceptedKey ? "trust" : "inspect");
    setPending(true);
    setError(null);
    setHostKey(null);
    // Stacks sign in again for every session, so a password is always saved.
    const entry: SshConnection = {
      ...draft,
      host: draft.host.trim(),
      port: String(port),
      user: draft.user.trim(),
      key: useKey ? draft.key : "",
      stored: !useKey,
    };
    try {
      if (acceptedKey) await trustSshHost(entry, acceptedKey);
      else {
        const key = await inspectSshHost(entry, requestId);
        if (request.current !== requestId) return;
        if (key) {
          setHostKey(key);
          return;
        }
      }
      if (request.current !== requestId) return;
      setStage("sign-in");
      await invoke("browse_remote_folders", {
        requestId,
        target: {
          kind: "ssh",
          host: entry.host,
          port,
          user: entry.user,
          key: useKey ? entry.key || null : null,
          password: useKey ? null : password,
          stored_password: false,
          remember_password: useKey ? null : true,
        },
        path: "",
      });
      if (request.current !== requestId) return;
      saveConnection(entry);
      connected.current = true;
      onConnected(entry);
    } catch (failure) {
      if (request.current !== requestId) return;
      setError(errorText(failure, "Could not connect to this server."));
      requestAnimationFrame(() => submitButton.current?.focus());
    } finally {
      if (request.current === requestId) {
        request.current = null;
        setPending(false);
      }
    }
  }

  function cancel() {
    cancelRemoteBrowse(request.current);
    request.current = null;
    setPending(false);
    requestAnimationFrame(() => submitButton.current?.focus());
  }

  async function browseKey() {
    try {
      const key = await invoke<string | null>("browse_ssh_key");
      if (key) setDraft((current) => ({ ...current, key }));
    } catch (failure) {
      setError(errorText(failure, "Could not choose a key file."));
    }
  }

  return (
    <Modal
      title="Connect SSH server"
      open
      onClose={onClose}
      closeDisabled={pending}
      initialFocus="input"
      onCloseAutoFocus={(event) => {
        const target = document.querySelector<HTMLElement>(
          connected.current ? "#stack-repository-path" : "[data-stack-new-ssh]",
        );
        if (!target) return;
        event.preventDefault();
        target.focus();
      }}
      className="w-[min(28rem,calc(100vw-2rem))]"
    >
      <form
        aria-label="SSH connection"
        className="space-y-3 p-4 sm:p-6"
        onSubmit={(event) => {
          event.preventDefault();
          void connect();
        }}
      >
        <fieldset
          disabled={pending || hostKey !== null}
          className="min-w-0 space-y-3"
        >
          <SshConnectionFields
            connection={draft}
            onChange={(field, value) => {
              setError(null);
              setDraft((current) => ({ ...current, [field]: value }));
            }}
            onAuthChange={(checked) => {
              setError(null);
              setPassword("");
              setDraft((current) => ({
                ...current,
                auth: checked ? "key" : "password",
              }));
            }}
            onBrowseKey={() => void browseKey()}
          />
          {!useKey && (
            <div className="block space-y-1">
              <Label htmlFor="stack-ssh-password">SSH password</Label>
              <Input
                id="stack-ssh-password"
                type="password"
                autoComplete="off"
                aria-describedby="stack-ssh-password-hint"
                value={password}
                onChange={(event) => {
                  setError(null);
                  setPassword(event.target.value);
                }}
              />
              <p
                id="stack-ssh-password-hint"
                className="text-xs text-muted-foreground"
              >
                ARMETIQ saves this password so the stack can sign in again.
              </p>
            </div>
          )}
        </fieldset>
        {hostKey && (
          <SshHostKey
            connection={draft}
            hostKey={hostKey}
            onTrust={() => void connect(hostKey)}
            onCancel={() => setHostKey(null)}
          />
        )}
        {pending && (
          <div className="flex items-center justify-between gap-2">
            <p role="status" className="text-sm text-muted-foreground">
              {stage === "inspect"
                ? "Checking SSH host identity…"
                : stage === "trust"
                  ? "Verifying the fingerprint again…"
                  : "Signing in to SSH…"}
            </p>
            {stage !== "trust" && (
              <Button variant="outline" size="sm" onClick={cancel}>
                Cancel request
              </Button>
            )}
          </div>
        )}
        {error && (
          <InlineError
            compact
            message={error}
            detail={`${draft.user}@${draft.host}:${draft.port}`}
          />
        )}
        <div className="flex justify-end">
          <Button
            ref={submitButton}
            type="submit"
            disabled={!complete || pending || hostKey !== null}
          >
            Connect
          </Button>
        </div>
      </form>
    </Modal>
  );
}
