import { ArrowLeft } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { BrowserAlwaysAllowSetting } from "../browser/browser-always-allow";
import { Button } from "../components/ui/button";
import { Label } from "../components/ui/label";
import { Switch } from "../components/ui/switch";
import { SessionTimelines } from "../conversation/run-telemetry";
import type { CheckoutSessions } from "../engine/pi-events";
import {
  getTraceEnabled,
  setTraceEnabled,
  subscribeTrace,
} from "../engine/run-trace";
import {
  getConfirmOneOffClose,
  getUnrestrictedAccess,
  setConfirmOneOffClose,
  setUnrestrictedAccess,
  subscribeDesktopPreferences,
} from "./desktop-preferences";

export function PrivacySettings({
  checkouts,
}: {
  checkouts: readonly CheckoutSessions[];
}) {
  const enabled = useSyncExternalStore(subscribeTrace, getTraceEnabled);
  const [mode, setMode] = useState(false);
  const [clearFailed, setClearFailed] = useState(false);
  const unrestricted = useSyncExternalStore(
    subscribeDesktopPreferences,
    getUnrestrictedAccess,
  );
  const confirmClose = useSyncExternalStore(
    subscribeDesktopPreferences,
    getConfirmOneOffClose,
  );
  const showingTimelines = enabled && mode;
  const recordingSwitch = useRef<HTMLButtonElement>(null);
  const openButton = useRef<HTMLButtonElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const focusAfterNavigation = useRef(false);

  useEffect(() => {
    if (!focusAfterNavigation.current) return;
    focusAfterNavigation.current = false;
    (showingTimelines ? backButton : openButton).current?.focus();
  }, [showingTimelines]);

  function navigate(next: boolean) {
    focusAfterNavigation.current = true;
    setMode(next);
  }

  function changeRecording(next: boolean) {
    setClearFailed(false);
    void setTraceEnabled(next).catch(() => setClearFailed(true));
  }

  if (showingTimelines) {
    return (
      <section
        aria-labelledby="telemetry-timelines-heading"
        className="flex h-full flex-col"
      >
        <div className="mb-3 shrink-0 space-y-2 px-4">
          <Button
            ref={backButton}
            size="sm"
            variant="ghost"
            className="-ml-2"
            onClick={() => navigate(false)}
          >
            <ArrowLeft aria-hidden="true" />
            Back to privacy
          </Button>
          <h2
            id="telemetry-timelines-heading"
            className="text-sm font-semibold"
          >
            Telemetry timelines
          </h2>
          <p className="text-sm text-muted-foreground">
            Recent activity recorded on this device. Choose a session to see its
            timeline without opening the chat. Copy JSON exports only the events
            in this view.
          </p>
        </div>
        <SessionTimelines checkouts={checkouts} />
      </section>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <Label htmlFor="unrestricted-access">Unrestricted access</Label>
          <p
            id="unrestricted-access-help"
            className="mt-1 text-sm text-muted-foreground"
          >
            Automatically approve agent confirmations, including destructive
            actions. Code intelligence setup and project trust still require
            your approval. Browser permissions are separate.
          </p>
        </div>
        <Switch
          id="unrestricted-access"
          aria-describedby="unrestricted-access-help"
          checked={unrestricted}
          onCheckedChange={setUnrestrictedAccess}
        />
      </div>
      <BrowserAlwaysAllowSetting />
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <Label htmlFor="confirm-one-off-close">
            Confirm before closing one-off sessions
          </Label>
          <p
            id="confirm-one-off-close-help"
            className="mt-1 text-sm text-muted-foreground"
          >
            Closing discards the conversation. Shift-click Close to skip
            confirmation once.
          </p>
          {!confirmClose && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setConfirmOneOffClose(true)}
            >
              Use default
            </Button>
          )}
        </div>
        <Switch
          id="confirm-one-off-close"
          aria-describedby="confirm-one-off-close-help"
          checked={confirmClose}
          onCheckedChange={setConfirmOneOffClose}
        />
      </div>
      <section aria-labelledby="run-telemetry-heading">
        <h2 id="run-telemetry-heading" className="text-sm font-semibold">
          Run telemetry
        </h2>
        <div className="mt-3 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <Label htmlFor="record-run-telemetry">Record run telemetry</Label>
            <p
              id="run-telemetry-scope"
              className="mt-1 text-sm text-muted-foreground"
            >
              Store run and tool timings, model token usage, and failures on
              this device. No prompts, replies, or tool inputs or outputs are
              recorded.
            </p>
            <p
              id="run-telemetry-clear"
              className="mt-2 text-sm text-muted-foreground"
            >
              Turning this off deletes all collected run telemetry on this
              device.
            </p>
          </div>
          <Switch
            ref={recordingSwitch}
            id="record-run-telemetry"
            aria-describedby="run-telemetry-scope run-telemetry-clear"
            checked={enabled}
            onCheckedChange={changeRecording}
          />
        </div>
        {clearFailed && !enabled && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <p role="alert" className="text-sm text-destructive">
              Some run telemetry could not be deleted.
            </p>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                recordingSwitch.current?.focus();
                changeRecording(false);
              }}
            >
              Retry deletion
            </Button>
          </div>
        )}
        <div className="mt-4">
          <Button
            ref={openButton}
            disabled={!enabled}
            onClick={() => navigate(true)}
          >
            Open telemetry
          </Button>
        </div>
      </section>
    </div>
  );
}
