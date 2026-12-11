import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { ExtendingText } from "@/components/ui/extending-text";
import logo from "../assets/logo.png";
import { displayPath } from "../display-path";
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

/** The WSL distribution or SSH `user@host` ARMETIQ is connecting to, if any. */
function useRemoteConnecting() {
  const [machine, setMachine] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const unlisten = listen<string | null>("remote-connecting", (event) =>
      setMachine(event.payload),
    );
    // A connection can start before this window listens, such as while restoring.
    unlisten
      .then(() => invoke<string | null>("remote_connecting"))
      .then(
        (current) => live && setMachine(current),
        () => undefined,
      );
    return () => {
      live = false;
      void unlisten.then((stop) => stop());
    };
  }, []);
  return machine;
}

type Splash = { project: string; step: string };

/** Holds a newly opened project behind a splash until its server, sessions and Pi are ready. */
export function useProjectSplash(
  state: Model,
  session: Model["session"],
): Splash | null {
  const [shownProject, setShownProject] = useState<string | null>(null);
  const machine = useRemoteConnecting();
  const { workspace, operation } = state;
  const project = workspace?.mainRoot ?? null;
  const opening = project !== null && project !== shownProject;
  const name =
    workspace?.stackName ?? (project ? displayPath(project) : "project");
  // Opening a remote folder can connect before the project itself is known.
  const switching =
    operation === "picker" ||
    operation === "restore" ||
    operation === "checkout";
  if (machine && (opening || switching))
    return {
      project: opening ? name : machine,
      step: "Connecting to server…",
    };
  const step = opening ? pendingStep(state, session) : null;
  if (opening && !step) setShownProject(project);
  return step ? { project: name, step } : null;
}

export function ProjectSplash({ project, step }: Splash) {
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
      </section>
    </div>
  );
}
