import { invoke } from "@tauri-apps/api/core";
import { Check, Copy, ExternalLink, LoaderCircle } from "lucide-react";
import { useState } from "react";
import { Button } from "../components/ui/button";
import { InlineError } from "../components/ui/inline-error";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { providerName } from "./issue-tracker";

export type Tracker = "github" | "gitlab";
export type TrackerAccounts = {
  provider: Tracker;
  installed: boolean;
  account: string | null;
  accounts: { id: string; login: string }[];
};
export type AccountCommand =
  | "sign_in_issue_tracker"
  | "add_issue_tracker_account"
  | "switch_issue_tracker_account"
  | "sign_out_issue_tracker";
export type Pending = { provider: Tracker; command: AccountCommand };
export type SignInStep = {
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

export function TrackerRow({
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
