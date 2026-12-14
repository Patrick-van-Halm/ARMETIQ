import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { Button } from "../components/ui/button";
import { InlineError } from "../components/ui/inline-error";
import { Textarea } from "../components/ui/textarea";
import { errorText } from "../engine/pi-events";
import {
  backupDesktopPreferences,
  resetPortablePreferences,
  restoreDesktopPreferences,
} from "./desktop-preferences";
import { replayOnboarding } from "./onboarding";
import type { UpdateStatus } from "./use-update-status";

export function DesktopMaintenance({
  status,
}: {
  status: UpdateStatus | null;
}) {
  const [backup, setBackup] = useState<string | null>(null);
  const [tips, setTips] = useState(false);
  const [storage, setStorage] = useState<number[] | null>(null);
  const [confirm, setConfirm] = useState<"reset" | "cleanup" | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function perform(action: () => Promise<unknown>, success = "") {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await action();
      setMessage(success);
    } catch (reason) {
      setError(errorText(reason, "The action could not be completed."));
    } finally {
      setBusy(false);
    }
  }
  const readStorage = async (removeBackup = false) => {
    setStorage(
      await invoke<number[]>("desktop_settings_storage", {
        removeBackup,
      }),
    );
  };
  const copyDiagnostics = async () => {
    // Build an allowlist; never copy paths, errors, prompts, configs, or credentials.
    const versions =
      status?.components.map(
        ({ label, version, phase }) =>
          `${label}: ${version ?? "unknown"} (${phase})`,
      ) ?? [];
    await navigator.clipboard.writeText(
      [
        `ARMETIQ: ${status?.appVersion ?? "unknown"}`,
        "Platform: Windows",
        ...versions,
      ].join("\n"),
    );
  };
  const restore = async () => {
    if (!backup) return;
    await restoreDesktopPreferences(backup);
    setBackup(null);
  };

  return (
    <section
      aria-labelledby="desktop-maintenance"
      className="mt-6 space-y-3 border-t border-border pt-4"
    >
      <h3
        id="desktop-maintenance"
        tabIndex={-1}
        className="text-sm font-semibold"
      >
        Backup and troubleshooting
      </h3>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() =>
            void perform(copyDiagnostics, "Redacted diagnostics copied.")
          }
        >
          Copy diagnostics
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() =>
            void perform(() => invoke("open_desktop_folder", { logs: false }))
          }
        >
          Open settings folder
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() =>
            void perform(() => invoke("open_desktop_folder", { logs: true }))
          }
        >
          Open logs folder
        </Button>
        <Button
          size="sm"
          variant="outline"
          aria-expanded={tips}
          onClick={() => {
            if (!tips) replayOnboarding();
            setTips(!tips);
          }}
        >
          Show setup tips again
        </Button>
      </div>
      {tips && (
        <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
          <li>Connect an account or API key in Settings → Providers.</li>
          <li>
            Open a project folder with Ctrl+O, or start a one-off chat from the
            home screen.
          </li>
          <li>Start a new session with Ctrl+N and pick a model with Ctrl+M.</li>
        </ol>
      )}
      <p className="text-xs text-muted-foreground">
        Diagnostics include versions and update states only. They leave out
        paths, logs, conversations, and credentials.
      </p>
      <div className="space-y-2 border-t border-border pt-3">
        <h4 className="text-sm font-medium">Portable preferences</h4>
        <p className="text-xs text-muted-foreground">
          Move startup, text size, notification, one-off close and auto-continue
          preferences between installations. Credentials, provider data, paths,
          and chat history are not included.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() =>
              void perform(
                () => navigator.clipboard.writeText(backupDesktopPreferences()),
                "Preferences backup copied. Paste it into a file to keep it.",
              )
            }
          >
            Copy preferences backup
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => setBackup(backup === null ? "" : null)}
          >
            Restore preferences
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => setConfirm("reset")}
          >
            Reset portable preferences
          </Button>
        </div>
        {backup !== null && (
          <div className="space-y-2">
            <Textarea
              aria-label="Preferences backup JSON"
              placeholder="Paste an ARMETIQ preferences backup…"
              value={backup}
              onChange={(event) => setBackup(event.target.value)}
            />
            <Button
              size="sm"
              disabled={busy || !backup.trim()}
              onClick={() =>
                void perform(
                  restore,
                  "Portable preferences replaced by the backup.",
                )
              }
            >
              Replace portable preferences
            </Button>
          </div>
        )}
      </div>
      <div className="space-y-2 border-t border-border pt-3">
        <h4 className="text-sm font-medium">Settings storage</h4>
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void perform(() => readStorage())}
        >
          {storage ? "Refresh storage sizes" : "Show storage sizes"}
        </Button>
        {storage && (
          <p className="text-xs text-muted-foreground">
            {[
              "Preferences",
              "Recovery backup",
              "Sessions and run diagnostics",
              "Installed engines and agents",
              "Download cache",
              "File recovery",
            ].map((label, i) => (
              <span className="block" key={label}>
                {label}: {storage[i]?.toLocaleString() ?? "Unknown"} bytes
              </span>
            ))}
            Cleanup never removes conversations, credentials or file drafts.
          </p>
        )}
        {!!storage?.[1] && (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => setConfirm("cleanup")}
          >
            Delete recovery backup
          </Button>
        )}
      </div>
      {confirm && (
        <div className="space-y-2 border-t border-border pt-3">
          <p className="text-sm">
            {confirm === "reset"
              ? "Reset all portable preferences to their defaults?"
              : "Permanently delete the backup from a previous settings recovery? Current settings won’t change."}
          </p>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => {
                setConfirm(null);
                if (confirm === "reset")
                  void perform(
                    resetPortablePreferences,
                    "Portable preferences reset.",
                  );
                else
                  void perform(
                    () => readStorage(true),
                    "Recovery backup deleted.",
                  );
              }}
            >
              {confirm === "reset" ? "Reset preferences" : "Delete backup"}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirm(null)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {error && <InlineError message={error} />}
      {message && (
        <p role="status" className="text-sm text-muted-foreground">
          {message}
        </p>
      )}
    </section>
  );
}
