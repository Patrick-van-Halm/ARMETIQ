import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Check, Copy, ExternalLink, LoaderCircle } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import { Button } from "../components/ui/button";
import { InlineError } from "../components/ui/inline-error";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Switch } from "../components/ui/switch";
import { errorText } from "../engine/pi-events";
import { useIssueSyncSetting } from "./issue-sync-setting";
import { providerName } from "./issue-tracker";

type Tracker = "github" | "gitlab";
type TrackerAccounts = {
  provider: Tracker;
  installed: boolean;
  account: string | null;
  accounts: { id: string; login: string }[];
};
type AccountCommand =
  | "sign_in_issue_tracker"
  | "add_issue_tracker_account"
  | "switch_issue_tracker_account"
  | "sign_out_issue_tracker";
type Pending = { provider: Tracker; command: AccountCommand };
type SignInStep = {
  provider: Tracker;
  stage: "installing" | "starting" | "code";
  code: string | null;
  url: string | null;
};

const cliName = { github: "GitHub CLI", gitlab: "GitLab CLI" };

function SignInProgress({
  step,
  onCancel,
}: {
  step: SignInStep | undefined;
  onCancel: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const { provider, code, url } = step ?? {};
  if (!step || !code || !url || !provider) {
    return (
      <div className="mt-3 flex items-center gap-2 text-sm text-muted-foreground">
        <LoaderCircle
          aria-hidden="true"
          className="size-4 animate-spin motion-reduce:animate-none"
        />
        <span role="status" className="min-w-0 flex-1">
          {step?.stage === "installing"
            ? `Installing the ${cliName[step.provider]}…`
            : "Starting sign-in…"}
        </span>
        {step?.stage !== "installing" && (
          <Button size="sm" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    );
  }
  return (
    <div className="mt-3 space-y-2">
      <p className="text-sm text-muted-foreground">
        Open the {providerName[provider]} sign-in page and enter this code:
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <code className="rounded-md border border-border bg-muted px-2 py-1 font-mono text-base tracking-widest">
          {code}
        </code>
        <Button
          size="sm"
          variant="ghost"
          aria-label="Copy code"
          onClick={() =>
            void navigator.clipboard.writeText(code).then(() => setCopied(true))
          }
        >
          {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          {copied ? "Copied" : "Copy"}
        </Button>
        <Button
          size="sm"
          onClick={() => void invoke("open_external_link", { url })}
        >
          <ExternalLink aria-hidden="true" /> Open sign-in page
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
      <p role="status" className="text-xs text-muted-foreground">
        Waiting for you to approve ARMETIQ in the browser…
      </p>
    </div>
  );
}

function TrackerRow({
  account,
  busy,
  step,
  onSignIn,
  onAddToken,
  tokenError,
  onSwitch,
  onSignOut,
  onCancel,
}: {
  account: TrackerAccounts;
  busy: Pending | null;
  step: SignInStep | undefined;
  onSignIn: () => void;
  onAddToken: (token: string) => void;
  tokenError: string;
  onSwitch: (accountId: string) => void;
  onSignOut: (accountId: string) => void;
  onCancel: () => void;
}) {
  const name = providerName[account.provider];
  const gitlab = account.provider === "gitlab";
  const updating = busy?.provider === account.provider;
  const signingIn = updating && busy.command === "sign_in_issue_tracker";
  const canSignIn =
    !gitlab || !account.accounts.some(({ id }) => id === "browser");
  return (
    <li className="p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium">{name}</h3>
        {canSignIn && !signingIn && (
          <Button size="sm" disabled={busy !== null} onClick={onSignIn}>
            {gitlab ? "Sign in with browser" : "Add account"}
          </Button>
        )}
      </div>
      {account.accounts.length > 0 ? (
        <ul className="mt-2 divide-y divide-border">
          {account.accounts.map(({ id, login }) => {
            const active = id === account.account;
            const method =
              id === "browser" ? "Browser sign-in" : "Access token";
            const tokens =
              gitlab && id !== "browser"
                ? account.accounts.filter(
                    (item) => item.id !== "browser" && item.login === login,
                  )
                : [];
            const numbered =
              tokens.length > 1
                ? `${method} ${tokens.findIndex((item) => item.id === id) + 1}`
                : method;
            const label = gitlab ? `${login} (${numbered})` : login;
            return (
              <li
                key={id}
                className="flex flex-wrap items-center justify-between gap-2 py-2"
              >
                <div className="min-w-0 text-sm">
                  <span className="break-all">{login}</span>
                  {gitlab && (
                    <span className="ml-2 text-xs text-muted-foreground">
                      {numbered}
                    </span>
                  )}
                  {active && (
                    <span className="ml-2 text-xs font-medium">Active</span>
                  )}
                </div>
                <div className="flex flex-wrap gap-1">
                  {!active && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy !== null}
                      aria-label={`Use ${name} account ${label}`}
                      onClick={() => onSwitch(id)}
                    >
                      Use account
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy !== null}
                    aria-label={`Remove ${name} account ${label}`}
                    onClick={() => onSignOut(id)}
                  >
                    Remove
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="mt-1 text-xs text-muted-foreground">
          {account.installed
            ? "Not signed in"
            : `Not signed in · ARMETIQ installs the ${cliName[account.provider]} when you sign in`}
        </p>
      )}
      {signingIn ? (
        <SignInProgress step={step} onCancel={onCancel} />
      ) : updating ? (
        <p role="status" className="mt-2 text-xs text-muted-foreground">
          Updating accounts…
        </p>
      ) : null}
      {gitlab && (
        <form
          className="mt-3 space-y-2 border-t border-border pt-3"
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault();
            if (busy) return;
            const form = event.currentTarget;
            const token = new FormData(form).get("token");
            form.reset();
            if (typeof token === "string" && token.trim())
              onAddToken(token.trim());
          }}
        >
          <div>
            <Label htmlFor="gitlab-access-token">Personal access token</Label>
            <p
              id="gitlab-token-help"
              className="mt-1 text-xs text-muted-foreground"
            >
              Create a GitLab personal access token with the{" "}
              <code>read_api</code> scope.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Input
              id="gitlab-access-token"
              name="token"
              type="password"
              autoComplete="off"
              aria-describedby="gitlab-token-help"
              className="w-auto flex-1 basis-40"
              disabled={busy !== null}
              required
            />
            <Button
              type="submit"
              size="sm"
              variant="outline"
              disabled={busy !== null}
            >
              Add token
            </Button>
          </div>
          {tokenError && <InlineError compact message={tokenError} />}
        </form>
      )}
    </li>
  );
}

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
