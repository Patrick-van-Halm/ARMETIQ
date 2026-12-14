import { LoaderCircle, Plug } from "lucide-react";
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import logo from "../assets/logo.png";
import { AnimatedHeight } from "../components/ui/animated-height";
import { Button } from "../components/ui/button";
import { InlineError } from "../components/ui/inline-error";
import {
  canChangeSession,
  canConnectProvider,
} from "../engine/pi-workspace-state";
import type { usePiWorkspace } from "../engine/use-pi-workspace";
import {
  desktopPreferences,
  subscribeDesktopPreferences,
} from "./desktop-preferences";
import { ProviderSignIn } from "./provider-sign-in";

type Pi = ReturnType<typeof usePiWorkspace>;
const tourKey = "armetiq:tour-complete";

export function replayOnboarding() {
  desktopPreferences.write(tourKey, "false");
}

const tourComplete = () => desktopPreferences.read(tourKey) === "true";

export function useOnboarding(pi: Pi) {
  const complete = useSyncExternalStore(
    subscribeDesktopPreferences,
    tourComplete,
  );
  const { state, startProviderSetup } = pi;
  const { session, workspace, providerAvailable, startError } = state;
  const needsSetup = !providerAvailable && (!complete || !workspace);
  const shouldStart =
    needsSetup && !session && !startError && canChangeSession(state);
  useEffect(() => {
    if (shouldStart) void startProviderSetup();
  }, [shouldStart, startProviderSetup]);

  const finishTour = useCallback(() => {
    desktopPreferences.write(tourKey, "true");
  }, []);
  const showTour = !complete && providerAvailable;
  const hasActiveSession = Boolean(session && !session.setup);
  useEffect(() => {
    // aislop-ignore-next-line react/set-state-in-effect -- persists tour completion once a real session starts
    if (showTour && hasActiveSession) finishTour();
  }, [showTour, hasActiveSession, finishTour]);

  return {
    needsSetup,
    showSetupProgress: !complete,
    tourStep: !showTour || hasActiveSession ? null : workspace ? 3 : 2,
    finishTour,
  };
}

export function ProviderSetup({
  pi,
  showProgress,
  onBrowse,
  browsing = false,
}: {
  pi: Pi;
  showProgress: boolean;
  onBrowse?: () => void;
  browsing?: boolean;
}) {
  const { state } = pi;
  const { listener, listenerError, session, startError, modelSettingsError } =
    state;
  const error =
    listenerError ??
    startError?.message ??
    (session && !session.connected
      ? (state.error ?? "The Pi engine disconnected.")
      : modelSettingsError);
  const loading = !state.modelSettings || state.operation === "settings";
  // Only Pi's model list can prove that no provider is connected.
  const noProvider = state.modelSettings?.models.length === 0;
  const [title, description] = noProvider
    ? [
        "Connect a provider",
        "Sign in with an account or API key so ARMETIQ can use an AI model.",
      ]
    : error
      ? [
          "Could not reach the Pi engine",
          "Your provider connections are unchanged. Try again to reconnect.",
        ]
      : ["Starting Pi engine", "This usually takes a few seconds."];
  const connect = useRef<HTMLButtonElement>(null);
  const canConnect = canConnectProvider(state) && !error && !loading;
  const view = state.providerAuth
    ? "auth"
    : error
      ? "error"
      : loading
        ? "loading"
        : "connect";
  useEffect(() => {
    if (canConnect) connect.current?.focus();
  }, [canConnect]);
  const retry = () => {
    if (listener === "failed") pi.retryListener();
    else if (startError) {
      if (startError.setup) void pi.startProviderSetup();
      else
        void pi.startSession(
          startError.args.sessionId,
          startError.args.checkout,
        );
    } else if (session?.connected) void pi.loadModelSettings();
    else if (session && !session.setup) void pi.startSession(session.id);
    else void pi.startProviderSetup();
  };

  return (
    <main className="grid h-full place-items-center overflow-y-auto px-5 py-8 sm:px-8">
      <section
        aria-labelledby="setup-heading"
        className="w-full max-w-md text-center"
      >
        <img src={logo} alt="" className="mx-auto mb-4 size-14" />
        {showProgress && noProvider && <TourProgress step={1} />}
        <h1
          id="setup-heading"
          className="text-2xl font-semibold tracking-tight"
        >
          {title}
        </h1>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          {description}
        </p>
        <div className="mt-6">
          <AnimatedHeight>
            <div
              key={view}
              className="animate-step-in motion-reduce:animate-none"
            >
              {state.notice?.urgent &&
                state.notice.signIn &&
                !state.providerAuth &&
                !error && (
                  <InlineError
                    className="mb-3"
                    message={state.notice.message}
                  />
                )}
              {state.providerAuth ? (
                <div className="rounded-lg border border-border bg-card p-4 text-left">
                  <ProviderSignIn pi={pi} inline />
                </div>
              ) : error ? (
                <InlineError
                  message={error}
                  action={{
                    label: "Try again",
                    disabled: listener !== "failed" && !canChangeSession(state),
                    onClick: retry,
                  }}
                />
              ) : loading ? (
                <p
                  role="status"
                  className="flex items-center justify-center gap-2 text-sm text-muted-foreground"
                >
                  <LoaderCircle
                    aria-hidden="true"
                    className="size-4 shrink-0 animate-spin motion-reduce:animate-none"
                  />
                  {/* One label for every startup phase keeps the text from flickering. */}
                  Preparing the Pi engine. First use may need a download…
                </p>
              ) : (
                <Button
                  ref={connect}
                  disabled={!canConnect}
                  onClick={() => void pi.connectProvider()}
                >
                  <Plug aria-hidden="true" /> Connect provider
                </Button>
              )}
            </div>
          </AnimatedHeight>
        </div>
        {onBrowse && !state.providerAuth && (
          <Button
            className="mt-3"
            variant="ghost"
            disabled={browsing}
            onClick={onBrowse}
          >
            Browse before connecting
          </Button>
        )}
      </section>
    </main>
  );
}

const tourLength = 3;

export function TourProgress({
  step,
  onSkip,
}: {
  step: number;
  onSkip?: () => void;
}) {
  return (
    <div className="mb-4 flex items-center justify-center gap-2.5 text-xs text-muted-foreground">
      <span>
        Step {step} of {tourLength}
      </span>
      <span aria-hidden="true" className="flex gap-1">
        {Array.from({ length: tourLength }, (_, index) => (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: fixed decorative segments
            key={index}
            className={`h-1 w-4 rounded-full ${index < step ? "bg-primary" : "bg-input"}`}
          />
        ))}
      </span>
      {onSkip && (
        <Button variant="ghost" size="sm" onClick={onSkip}>
          Skip tips
        </Button>
      )}
    </div>
  );
}
