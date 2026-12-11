import {
  ArrowLeft,
  Check,
  ChevronRight,
  Copy,
  ExternalLink,
  LoaderCircle,
} from "lucide-react";
import { useEffect, useState } from "react";
import { HoverCard } from "@/components/ui/hover-card";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { Label } from "@/components/ui/label";
import { Button } from "../components/ui/button";
import { InlineError } from "../components/ui/inline-error";
import { PiDialogPrompt } from "../conversation/pi-dialog";
import type { usePiWorkspace } from "../engine/use-pi-workspace";

type Pi = ReturnType<typeof usePiWorkspace>;

function CopyLinkButton({ url }: { url: string }) {
  const [result, setResult] = useState<"copied" | "failed" | null>(null);
  useEffect(() => {
    if (!result) return;
    const timer = window.setTimeout(() => setResult(null), 2000);
    return () => window.clearTimeout(timer);
  }, [result]);
  return (
    <Button
      variant="outline"
      onClick={() => {
        navigator.clipboard.writeText(url).then(
          () => setResult("copied"),
          () => setResult("failed"),
        );
      }}
    >
      {result === "copied" ? (
        <Check aria-hidden="true" className="text-success" />
      ) : (
        <Copy aria-hidden="true" />
      )}
      <span aria-live="polite">
        {result === "copied"
          ? "Copied"
          : result === "failed"
            ? "Could not copy"
            : "Copy link"}
      </span>
    </Button>
  );
}

function Spinner() {
  return (
    <LoaderCircle
      aria-hidden="true"
      className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
    />
  );
}

export function ProviderSignIn({
  pi,
  inline = false,
}: {
  pi: Pi;
  inline?: boolean;
}) {
  const {
    providerAuth: auth,
    dialogs: [pending],
  } = pi.state;
  const path = auth?.path ?? [];
  const backStage = path.at(-1)?.stage;
  const canGoBack = Boolean(
    backStage && !auth?.starting && !auth?.cancelling && !auth?.goingBack,
  );
  const { goBackProviderAuth } = pi;
  useEffect(() => {
    if (!canGoBack || !backStage) return;
    function onKey(event: KeyboardEvent) {
      if (!event.altKey || event.key !== "ArrowLeft" || !backStage) return;
      event.preventDefault();
      void goBackProviderAuth(backStage);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canGoBack, backStage, goBackProviderAuth]);
  if (!auth) return null;
  // Hide the old prompt while Pi rewinds so it cannot be answered.
  const request = auth.goingBack ? undefined : pending;
  const leaving = auth.cancelling || auth.goingBack;
  const url = leaving ? undefined : auth.url;
  const code = leaving ? undefined : auth.code;
  const status = (!request || url || auth.error || auth.cancelling) && (
    <div className="mb-4 space-y-3">
      <p
        role="status"
        className="flex items-center gap-2 text-sm leading-6 text-muted-foreground wrap-anywhere"
      >
        {!url && !code && !auth.error && <Spinner />}
        {auth.cancelling
          ? "Cancelling sign-in…"
          : auth.goingBack
            ? "Going back…"
            : auth.message}
      </p>
      {code && (
        <div className="flex flex-wrap items-center gap-2">
          <Label htmlFor="provider-device-code">Device code</Label>
          <Input
            id="provider-device-code"
            readOnly
            value={code}
            onFocus={(event) => event.currentTarget.select()}
            className="w-40 max-w-full font-mono"
          />
        </div>
      )}
      {url && (
        <>
          <div className="flex flex-wrap gap-2">
            <Button
              data-initial-focus
              onClick={() => void pi.openProviderAuthUrl()}
            >
              <ExternalLink aria-hidden="true" /> Open in browser
            </Button>
            <CopyLinkButton url={url} />
          </div>
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <Spinner /> Waiting for you to finish in your browser…
          </p>
        </>
      )}
      {auth.error && <InlineError message={auth.error} />}
    </div>
  );
  const panel = (
    <>
      {backStage && (
        <div className="mb-4 flex min-w-0 items-center gap-1 border-b border-border pb-3">
          <Button
            variant="ghost"
            size="sm"
            className="-ml-2.5 gap-1.5 [&_svg]:size-3.5"
            disabled={!canGoBack}
            aria-label="Back"
            aria-keyshortcuts="Alt+ArrowLeft"
            onClick={() => void pi.goBackProviderAuth(backStage)}
          >
            <ArrowLeft aria-hidden="true" /> Back
            <Kbd className="ml-0.5 inline-flex h-4 items-center gap-0.5 py-0 leading-none">
              Alt
              <ArrowLeft aria-hidden="true" className="size-2.5!" />
            </Kbd>
          </Button>
          <span aria-hidden="true" className="mx-1 h-4 w-px bg-border" />
          <ol
            aria-label="Your sign-in choices"
            className="flex min-w-0 flex-1 items-center gap-0.5 text-xs"
          >
            {path.map((entry, index) => {
              const name =
                entry.stage === "provider" ? "provider" : "sign-in method";
              return (
                <li
                  key={entry.stage}
                  className="flex min-w-0 items-center gap-0.5"
                >
                  {index > 0 && (
                    <ChevronRight
                      aria-hidden="true"
                      className="size-3 shrink-0 text-muted-foreground"
                    />
                  )}
                  <HoverCard content={`Change ${name}: ${entry.label}`}>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={!canGoBack}
                      aria-label={`Change ${name}: ${entry.label}`}
                      onClick={() => void pi.goBackProviderAuth(entry.stage)}
                      className="min-w-0 truncate px-1.5 font-normal text-muted-foreground"
                    >
                      {entry.label}
                    </Button>
                  </HoverCard>
                </li>
              );
            })}
          </ol>
        </div>
      )}
      {status}
    </>
  );
  return (
    <PiDialogPrompt
      inline={inline}
      request={request}
      auth={{
        panel,
        browserFlow: Boolean(url),
        cancel: () => void pi.cancelProviderAuth(),
        cancelDisabled: auth.starting || auth.cancelling || auth.goingBack,
      }}
      onAnswer={pi.answerDialog}
      onExpire={pi.dismissDialog}
    />
  );
}
