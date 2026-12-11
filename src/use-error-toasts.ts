import { useEffect, useRef } from "react";
import { useToast } from "./components/ui/toast";
import { canChangeSession } from "./engine/pi-workspace-state";
import type { usePiWorkspace } from "./engine/use-pi-workspace";

type ToastSource = {
  id: string;
  message: string | null | undefined;
  detail?: string | undefined;
  tone?: "error" | "info";
  actionLabel?: string | undefined;
  actionDisabled?: boolean;
  run?: (() => void) | undefined;
  sticky?: boolean;
  dismissible?: boolean;
  onClose?: () => void;
};

// Toasts cover app-wide problems and results with no visible place to show them.
// Errors tied to a visible control or panel render inline there instead.
export function useErrorToasts(
  pi: ReturnType<typeof usePiWorkspace>,
  {
    setupScreen,
    conversationVisible,
  }: { setupScreen: boolean; conversationVisible: boolean },
) {
  const { show, dismiss } = useToast();
  const { state } = pi;
  const { session, notice } = state;
  const disconnected = Boolean(session && !session.connected);
  const conversationShowsErrors =
    conversationVisible && Boolean(session && !session.setup);
  const sessionMessage =
    setupScreen || conversationShowsErrors
      ? null
      : (state.error ?? (disconnected ? "The Pi engine disconnected." : null));
  const sources: ToastSource[] = [
    {
      id: "listener",
      message: setupScreen ? null : state.listenerError,
      actionLabel: "Retry connection",
      run: pi.retryListener,
      sticky: true,
      dismissible: false,
    },
    {
      id: "session",
      message: sessionMessage,
      detail:
        disconnected && !session?.setup
          ? "Reopen the session to continue. Check the transcript before resending a prompt."
          : undefined,
      actionLabel: disconnected
        ? session?.setup
          ? "Retry"
          : "Reopen session"
        : undefined,
      actionDisabled: !canChangeSession(state),
      run: () => {
        if (session?.setup) void pi.startProviderSetup();
        else if (session) void pi.startSession(session.id);
      },
      sticky: disconnected,
      dismissible: !disconnected,
    },
    {
      id: "notice",
      // Setup and Settings show failed sign-ins beside Connect provider.
      message:
        notice?.loop || (notice?.urgent && notice.signIn)
          ? null
          : notice?.message,
      tone: notice?.urgent ? "error" : "info",
      onClose: pi.dismissNotice,
    },
  ];

  const latest = useRef(sources);
  const closed = useRef(new Map<string, string>());
  useEffect(() => {
    latest.current = sources;
  });
  const signature = JSON.stringify(
    sources.map(({ run: _run, onClose: _onClose, ...source }) => source),
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: the signature covers every displayed field
  useEffect(() => {
    for (const source of latest.current) {
      const { id, message, actionLabel } = source;
      if (!message) {
        closed.current.delete(id);
        dismiss(id);
      } else if (closed.current.get(id) !== message) {
        show({
          id,
          message,
          detail: source.detail,
          tone: source.tone ?? "error",
          sticky: source.sticky,
          dismissible: source.dismissible,
          action: actionLabel
            ? {
                label: actionLabel,
                disabled: source.actionDisabled,
                onClick: () =>
                  latest.current.find((item) => item.id === id)?.run?.(),
              }
            : undefined,
          onClose: () => {
            closed.current.set(id, message);
            latest.current.find((item) => item.id === id)?.onClose?.();
          },
        });
      }
    }
  }, [signature, show, dismiss]);
}
