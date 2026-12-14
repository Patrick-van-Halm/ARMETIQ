import { invoke } from "@tauri-apps/api/core";
import { RefreshCw } from "lucide-react";
import { useState } from "react";
import logo from "../assets/logo.png";
import { Button } from "../components/ui/button";
import { InlineError } from "../components/ui/inline-error";
import { errorText } from "../engine/pi-events";
import { DesktopMaintenance } from "./desktop-maintenance";
import { type UpdateComponent, useUpdateStatus } from "./use-update-status";

function phaseText({ phase, target }: UpdateComponent) {
  switch (phase) {
    case "waiting":
      return "Waiting to check…";
    case "checking":
      return "Checking for updates…";
    case "updating":
      return target ? `Updating to ${target}…` : "Updating…";
    case "current":
      return "Up to date";
    case "notInstalled":
    case "onDemand":
      return null;
    case "failed":
      return "Update failed";
  }
}

export function AboutPanel({ active }: { active: boolean }) {
  const { status, failed } = useUpdateStatus(active);
  const [checkError, setCheckError] = useState<string | null>(null);

  async function checkNow() {
    setCheckError(null);
    try {
      await invoke("check_for_updates");
    } catch (error) {
      setCheckError(errorText(error, "Could not check for updates."));
    }
  }

  return (
    <section aria-labelledby="about-heading">
      <h2 id="about-heading" className="text-lg font-semibold">
        About
      </h2>
      <div className="mt-5 flex items-center gap-4">
        <img src={logo} alt="" className="size-14 shrink-0" />
        <div>
          <p className="text-xl font-semibold tracking-wide">ARMETIQ</p>
          <p className="text-sm text-muted-foreground">
            Built by Patrick van Halm
          </p>
        </div>
      </div>
      {status ? (
        <>
          <p className="mt-4 text-sm text-muted-foreground">
            ARMETIQ desktop releases are separate from Pi engine, runtime, and
            agent updates.
          </p>
          <Button
            className="mt-2"
            size="sm"
            variant="outline"
            onClick={() =>
              void invoke("open_external_link", {
                url: "https://github.com/Patrick-van-Halm/ARMETIQ/releases",
              }).catch((error: unknown) =>
                setCheckError(
                  errorText(error, "Could not open release notes."),
                ),
              )
            }
          >
            Release notes
          </Button>
          <dl className="mt-5 divide-y divide-border border-t border-border text-sm">
            <div className="flex justify-between gap-4 py-2.5">
              <dt>ARMETIQ version</dt>
              <dd className="break-all text-muted-foreground">
                {status.appVersion}
              </dd>
            </div>
            {status.components.map((component) => {
              const text = phaseText(component);
              return (
                <div
                  key={component.id}
                  className="flex justify-between gap-4 py-2.5"
                >
                  <dt>{component.label}</dt>
                  <dd className="min-w-0 text-right">
                    <span className="block break-all text-muted-foreground">
                      {component.version ?? "Not installed"}
                    </span>
                    {text && (
                      <span
                        className={`block text-xs ${component.phase === "failed" ? "text-destructive" : "text-muted-foreground"}`}
                      >
                        {text}
                      </span>
                    )}
                    {component.message && (
                      <span className="block max-w-80 text-xs text-muted-foreground">
                        {component.message}
                      </span>
                    )}
                  </dd>
                </div>
              );
            })}
          </dl>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
            <p role="status" className="text-sm text-muted-foreground">
              {status.checking
                ? "Checking for updates…"
                : status.checkedAt
                  ? `Runtime updates install automatically. Last checked ${new Date(status.checkedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.`
                  : "Runtime updates install automatically."}
            </p>
            <Button
              variant="outline"
              size="sm"
              disabled={status.checking}
              onClick={() => void checkNow()}
            >
              <RefreshCw
                aria-hidden="true"
                className={status.checking ? "animate-spin" : undefined}
              />
              {status.checking ? "Checking…" : "Check runtime updates"}
            </Button>
          </div>
          {checkError && <InlineError className="mt-3" message={checkError} />}
        </>
      ) : (
        <p role="status" className="mt-5 text-sm text-muted-foreground">
          {failed
            ? "Version information is unavailable."
            : "Loading version information…"}
        </p>
      )}
      {active && <DesktopMaintenance status={status} />}
    </section>
  );
}
