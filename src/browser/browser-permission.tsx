import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { HoverCard } from "@/components/ui/hover-card";
import { InlineError } from "@/components/ui/inline-error";
import { Modal } from "@/components/ui/modal";
import {
  type DialogAnswer,
  errorText,
  type PiDialog,
} from "@/engine/pi-events";
import { notifyRun } from "@/engine/use-pi-workspace";
import { useBrowserAlwaysAllow } from "./browser-always-allow";
import {
  interactBrowser,
  listBrowserTabs,
  setBrowserTabLock,
} from "./browser-client";
import { useBrowserEmulationPresets } from "./browser-emulation-presets";
import { approveBrowserRequest } from "./browser-permission-approve";
import {
  describeInteraction,
  describeRequest,
  noPreviewPage,
  signInPrefix,
} from "./browser-permission-text";
import {
  type BrowserRequest,
  browserRequestAutoApproves,
  isBrowserDiagnostic,
  isBrowserTabLock,
  resolvePreview,
} from "./browser-request";
import { siteOrigin, useBrowserSitePermissions } from "./browser-workspace";
import { useBrowserState } from "./use-browser-state";

export function BrowserPermission({
  request,
  dialog,
  owner,
  profile,
  foreground,
  onWaiting,
  onAnswer,
  onShow,
}: {
  request: BrowserRequest;
  dialog: PiDialog;
  owner: string;
  profile: string;
  foreground: boolean;
  onWaiting: (
    owner: string,
    dialog: PiDialog,
    waiting: boolean | "sign-in",
  ) => void;
  onAnswer: (
    request: PiDialog,
    answer: DialogAnswer,
    owner: string,
  ) => Promise<void>;
  onShow: () => void;
}) {
  const tabLock = isBrowserTabLock(request.action);
  const { state, unavailable } = useBrowserState(
    !("input" in request) && !tabLock,
    false,
    profile,
  );
  const page = state?.loading || state?.error ? "" : state?.url;
  const presets = useBrowserEmulationPresets();
  const preview =
    request.action === "emulate"
      ? resolvePreview(request.preview, presets)
      : null;
  const [agentTabId, setAgentTabId] = useState<number | null>();
  const checkPreviewTab = Boolean(preview?.summary);
  useEffect(() => {
    if (!checkPreviewTab) return;
    let active = true;
    void listBrowserTabs(profile).then(
      (tabs) => {
        if (active) setAgentTabId(tabs.find(({ agent }) => agent)?.id ?? null);
      },
      () => {
        if (active) setAgentTabId(null);
      },
    );
    return () => {
      active = false;
    };
  }, [checkPreviewTab, profile]);
  const navigationId = state?.navigationId;
  const previewTarget =
    agentTabId != null && page && navigationId != null
      ? { tabId: agentTabId, url: page, navigationId }
      : null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [alwaysAllow, setAlwaysAllow] = useBrowserAlwaysAllow();
  const [signIn, setSignIn] = useState(false);
  const lifetime = useRef<AbortController | null>(null);
  const submitting = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);

  function approve(signal: AbortSignal) {
    return approveBrowserRequest(
      {
        request,
        owner,
        profile,
        page,
        navigationId,
        preview,
        previewTarget,
        onShow,
      },
      signal,
    );
  }

  async function submit(allowed: boolean | string) {
    const signal = lifetime.current?.signal;
    if (submitting.current || !signal || signal.aborted) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      let answer: DialogAnswer = { cancelled: true };
      if (typeof allowed === "string") {
        answer = { value: JSON.stringify({ error: allowed }) };
      } else if (allowed) {
        try {
          if (signIn) {
            await interactBrowser({ action: "show" }, profile);
            if (signal.aborted) return;
            onShow();
            onWaiting(owner, dialog, "sign-in");
            return;
          }
          answer = await approve(signal);
        } catch (cause) {
          if (signal.aborted) return;
          const message = errorText(cause, "Could not use the browser.");
          if (signIn) throw cause;
          if (message.startsWith(signInPrefix)) {
            await setBrowserTabLock("clear", owner, profile);
            if (signal.aborted) return;
            setSignIn(true);
            notifyRun("attention");
            submitting.current = false;
            setBusy(false);
            return;
          }
          answer = { value: JSON.stringify({ error: message }) };
        }
      }
      if (!signal.aborted) await onAnswer(dialog, answer, owner);
    } catch (cause) {
      if (signal.aborted) return;
      if (automatic && !tabLock) notifyRun("attention");
      setError(errorText(cause, "Could not send the browser response."));
      submitting.current = false;
      setBusy(false);
    }
  }

  const description = describeRequest(request.action);
  const destination =
    "input" in request
      ? request.input
      : "tab" in request
        ? `Tab [${request.tab}]`
        : request.action === "tabs"
          ? "All open tabs"
          : page;
  // Without a page, approval still runs so the agent gets the browser's own error instead of waiting.
  const settled = Boolean(
    destination || unavailable || (state && !state.loading),
  );
  const diagnostic = isBrowserDiagnostic(request.action);
  const previewError =
    preview?.error ??
    (preview &&
    (agentTabId === null || (settled && (!page || navigationId == null)))
      ? noPreviewPage
      : "");
  const navigationSite =
    request.action === "open" || request.action === "new_tab"
      ? siteOrigin(request.input)
      : undefined;
  const site = "input" in request ? navigationSite : siteOrigin(page);
  const permissions = useBrowserSitePermissions(profile);
  const askForSite = Boolean(site && permissions.alwaysAsk.includes(site));
  const automatic =
    Boolean(
      navigationSite &&
        permissions.navigation.includes(navigationSite) &&
        !askForSite,
    ) ||
    browserRequestAutoApproves(request, alwaysAllow && !askForSite) ||
    (diagnostic && settled && !page) ||
    Boolean(previewError);
  const notifyPermission =
    !automatic && (alwaysAllow || Boolean(previewTarget && !busy));
  useEffect(() => {
    // The engine defers attention for these requests until a page is ready.
    if (notifyPermission) notifyRun("attention");
  }, [notifyPermission]);
  const approveAutomatically = useEffectEvent(() => {
    void submit(previewError ? previewError : true);
  });
  const respondAutomatically = signIn
    ? foreground && "handoff"
    : automatic &&
      (preview ? Boolean(previewError || previewTarget) : tabLock || settled);
  useEffect(() => {
    // aislop-ignore-next-line react/set-state-in-effect -- answers the engine's pending browser request, an external system
    if (respondAutomatically) approveAutomatically();
  }, [respondAutomatically]);
  const prompt = !tabLock && ((!automatic && !signIn) || Boolean(error));
  const reportWaiting = useEffectEvent((waiting: boolean) =>
    onWaiting(owner, dialog, waiting),
  );
  const waiting = (prompt || (signIn && !foreground)) && !busy;
  useEffect(() => {
    reportWaiting(waiting);
  }, [waiting]);
  if (!foreground || !prompt) return null;
  const message =
    unavailable ||
    (state?.loading
      ? "Waiting for the page to finish loading…"
      : state
        ? "No page is ready."
        : "Checking the page…");
  return (
    <Modal
      title="Browser permission"
      open
      onClose={() => void submit(false)}
      closeDisabled={busy}
      initialFocus="[data-browser-deny]"
      className="w-[min(28rem,calc(100%-2rem))]"
    >
      <div className="space-y-3 p-4">
        <p className="text-sm">
          {signIn ? "Open the browser to sign in yourself." : description}
        </p>
        {"interaction" in request && (
          <p className="max-h-32 overflow-auto wrap-anywhere text-sm">
            {describeInteraction(request.action, request.interaction)}
          </p>
        )}
        {preview?.summary && (
          <p className="max-h-32 overflow-auto wrap-anywhere text-sm">
            {preview.summary}
          </p>
        )}
        <p className="max-h-32 overflow-auto wrap-anywhere font-mono text-xs text-muted-foreground">
          {destination || message}
        </p>
        {error && <InlineError message={error} />}
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            data-browser-deny
            variant="outline"
            disabled={busy}
            onClick={() => void submit(false)}
          >
            Deny
          </Button>
          {!signIn && !askForSite && !navigationSite && (
            <HoverCard content="Allow browser actions, including diagnostics and device previews. You handle sign-ins. Change this in Settings > Privacy.">
              <Button
                variant="outline"
                disabled={
                  busy || !destination || Boolean(preview && !previewTarget)
                }
                onClick={() => {
                  setAlwaysAllow(true);
                  void submit(true);
                }}
              >
                Always allow
              </Button>
            </HoverCard>
          )}
          {navigationSite && (
            <HoverCard
              content={`Allow opening ${navigationSite} until ARMETIQ closes. This does not allow reading, sign-in or interaction.`}
            >
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => {
                  permissions.setSite(navigationSite, "session");
                  void submit(true);
                }}
              >
                Allow opening for this session
              </Button>
            </HoverCard>
          )}
          <Button
            disabled={
              busy || !destination || Boolean(preview && !previewTarget)
            }
            onClick={() => void submit(true)}
          >
            {signIn ? "Show browser" : "Allow once"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
