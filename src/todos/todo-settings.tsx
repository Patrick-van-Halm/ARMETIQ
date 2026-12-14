import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { LoaderCircle } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import { InlineError } from "../components/ui/inline-error";
import { Label } from "../components/ui/label";
import { Switch } from "../components/ui/switch";
import { errorText } from "../engine/pi-events";
import { useIssueSyncSetting } from "./issue-sync-setting";
import {
  type AccountCommand,
  type Pending,
  type SignInStep,
  type Tracker,
  type TrackerAccounts,
  TrackerRow,
} from "./tracker-row";

export function TodoSettings() {
  const [enabled, setEnabled] = useIssueSyncSetting();
  const [accounts, setAccounts] = useState<TrackerAccounts[]>();
  const [busy, setBusy] = useState<Pending | null>(null);
  const [step, setStep] = useState<SignInStep>();
  const [error, setError] = useState("");
  const [tokenError, setTokenError] = useState("");

  async function load() {
    try {
      setAccounts(await invoke<TrackerAccounts[]>("issue_tracker_accounts"));
    } catch (cause) {
      setError(errorText(cause, "Could not check your sign-ins."));
    }
  }

  const loadOnOpen = useEffectEvent(() => void load());
  useEffect(() => {
    // aislop-ignore-next-line react/set-state-in-effect -- state changes only after the IPC request completes
    loadOnOpen();
  }, []);

  useEffect(() => {
    const stop = listen<SignInStep>("issue-tracker-sign-in", (event) =>
      setStep(event.payload),
    );
    return () => void stop.then((unlisten) => unlisten());
  }, []);

  async function run(
    provider: Tracker,
    command: AccountCommand,
    args: Record<string, string>,
  ) {
    if (busy) return;
    setBusy({ provider, command });
    setStep(undefined);
    setError("");
    setTokenError("");
    try {
      const next = await invoke<TrackerAccounts>(command, args);
      setAccounts((current) =>
        current?.map((item) => (item.provider === provider ? next : item)),
      );
    } catch (cause) {
      if (command === "add_issue_tracker_account") {
        setTokenError(
          "Couldn't add the GitLab token. Check that it’s valid and has the read_api scope.",
        );
      } else {
        setError(errorText(cause, "Couldn't update accounts. Try again."));
      }
    } finally {
      setBusy(null);
      setStep(undefined);
    }
  }

  return (
    <section aria-labelledby="issue-sync-heading">
      <h2 id="issue-sync-heading" className="text-sm font-semibold">
        Issue sync
      </h2>
      <p className="mt-1 mb-3 text-sm text-muted-foreground">
        ARMETIQ uses its own GitHub and GitLab CLIs. The active account for each
        tracker is used for issue sync and new agent sessions. Existing WSL and
        SSH sessions keep the credentials they started with.
      </p>
      {error && <InlineError className="mb-3" compact message={error} />}
      {!accounts ? (
        !error && (
          <p
            role="status"
            className="flex items-center gap-2 text-sm text-muted-foreground"
          >
            <LoaderCircle
              aria-hidden="true"
              className="size-4 animate-spin motion-reduce:animate-none"
            />
            Checking sign-ins…
          </p>
        )
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border bg-card">
          {accounts.map((account) => (
            <TrackerRow
              key={account.provider}
              account={account}
              busy={busy}
              tokenError={account.provider === "gitlab" ? tokenError : ""}
              step={step?.provider === account.provider ? step : undefined}
              onSignIn={() =>
                void run(account.provider, "sign_in_issue_tracker", {
                  provider: account.provider,
                })
              }
              onAddToken={(token) =>
                void run("gitlab", "add_issue_tracker_account", { token })
              }
              onSwitch={(accountId) =>
                void run(account.provider, "switch_issue_tracker_account", {
                  provider: account.provider,
                  accountId,
                })
              }
              onSignOut={(accountId) =>
                void run(account.provider, "sign_out_issue_tracker", {
                  provider: account.provider,
                  accountId,
                })
              }
              onCancel={() =>
                void invoke("cancel_issue_tracker_sign_in").catch(() =>
                  setError("Couldn't cancel sign-in. Try again."),
                )
              }
            />
          ))}
        </ul>
      )}
      <div className="mt-4 flex items-start justify-between gap-4">
        <div className="min-w-0">
          <Label htmlFor="auto-sync-issues">Automatically sync issues</Label>
          <p
            id="auto-sync-issues-help"
            className="mt-1 text-sm text-muted-foreground"
          >
            Refresh the selected repository every 10 minutes while Todos is open
            and ARMETIQ is visible, after you sync it manually once. Sync reads
            from the tracker. It never posts comments or changes issue status.
          </p>
        </div>
        <Switch
          id="auto-sync-issues"
          aria-describedby="auto-sync-issues-help"
          checked={enabled}
          disabled={busy !== null}
          onCheckedChange={setEnabled}
        />
      </div>
    </section>
  );
}
