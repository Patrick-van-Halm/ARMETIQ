import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { ExtendingText } from "@/components/ui/extending-text";
import { InlineError } from "@/components/ui/inline-error";
import logo from "../assets/logo.png";
import { displayPath, remoteFolder } from "../display-path";
import { errorText } from "../engine/pi-events";
import type { Model } from "../engine/pi-workspace-state";

/** What an opening project still waits on, or null once it can be shown. */
function pendingStep(state: Model, session: Model["session"]) {
  // Errors, sign-in and Pi questions need the app, so they end the wait.
  if (
    state.startError ||
    state.listError ||
    state.error ||
    state.providerAuth ||
    state.dialogs.length
  )
    return null;
  if (state.listing && !state.checkouts.length) return "Loading sessions…";
  if (state.operation === "start") return "Starting Pi engine…";
  if (session?.connected && !session.ready)
    return session.resumed ? "Loading conversation…" : "Starting Pi engine…";
  return null;
}

type RemoteProgress = {
  id: string;
  machine: string;
  step: string;
  cancelling: boolean;
};

/** A newly opening remote engine, not a running remote session. */
function useRemoteConnecting() {
  const [progress, setProgress] = useState<RemoteProgress | null>(null);
  useEffect(() => {
    let live = true;
    let received = false;
    const unlisten = listen<RemoteProgress | null>(
      "remote-connecting",
      (event) => {
        received = true;
        if (live) setProgress(event.payload);
      },
    );
    // A connection can start before this window listens, such as while restoring.
    unlisten
      .then(() => invoke<RemoteProgress | null>("remote_connecting"))
      .then(
        (current) => live && !received && setProgress(current),
        () => undefined,
      );
    return () => {
      live = false;
      void unlisten.then(
        (stop) => stop(),
        () => undefined,
      );
    };
  }, []);
  return progress;
}

type Splash = {
  project: string;
  step: string;
  location: string;
  connection?: RemoteProgress;
};

/** Holds a newly opened project behind a splash until its server, sessions and Pi are ready. */
export function useProjectSplash(
  state: Model,
  session: Model["session"],
): Splash | null {
  const [shownProject, setShownProject] = useState<string | null>(null);
  const connection = useRemoteConnecting();
  const { workspace, operation } = state;
  const project = workspace?.mainRoot ?? null;
  const opening = project !== null && project !== shownProject;
  const name =
    workspace?.stackName ?? (project ? displayPath(project) : "project");
  // Opening a remote folder can connect before the project itself is known.
  const switching =
    operation === "picker" ||
    operation === "restore" ||
    operation === "checkout" ||
    operation === "start";
  if (connection && (opening || switching))
    return {
      project: opening ? name : "remote workspace",
      step: connection.cancelling ? "Cancelling connection…" : connection.step,
      location: connection.machine,
      connection,
    };
  const step = opening ? pendingStep(state, session) : null;
  if (opening && !step) setShownProject(project);
  const remote = project ? remoteFolder(project) : null;
  const location = remote
    ? `${remote.kind === "ssh" ? "SSH" : "WSL"} · ${remote.connection}`
    : workspace?.stackName
      ? "Stack workspace"
      : "Local";
  return step ? { project: name, step, location } : null;
}

export function ProjectSplash({ project, step, location, connection }: Splash) {
  const [cancelError, setCancelError] = useState<string>();
  async function cancel(id: string) {
    setCancelError(undefined);
    try {
      await invoke("cancel_remote_connecting", { id });
    } catch (failure) {
      setCancelError(errorText(failure, "Could not cancel the connection."));
    }
  }
  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-background px-5">
      <section
        aria-labelledby="project-splash-heading"
        className="animate-step-in text-center motion-reduce:animate-none"
      >
        <img src={logo} alt="" className="mx-auto mb-5 size-24" />
        <p className="text-2xl font-semibold tracking-[0.25em] pl-[0.25em]">
          ARMETIQ
        </p>
        <h1
          id="project-splash-heading"
          className="mt-2 max-w-md text-base text-muted-foreground"
        >
          <ExtendingText>Opening {project}</ExtendingText>
        </h1>
        <p
          role="status"
          className="mt-3 flex items-center justify-center gap-2 text-sm text-muted-foreground"
        >
          <LoaderCircle
            aria-hidden="true"
            className="size-4 shrink-0 animate-spin motion-reduce:animate-none"
          />
          {step}
        </p>
        <p className="mt-1 wrap-anywhere text-xs text-muted-foreground">
          {location}
        </p>
        {connection && (
          <Button
            className="mt-4"
            variant="outline"
            size="sm"
            disabled={connection.cancelling}
            onClick={() => void cancel(connection.id)}
          >
            Cancel connection
          </Button>
        )}
        {cancelError && <InlineError className="mt-3" message={cancelError} />}
      </section>
    </div>
  );
}
