import { type ReactNode, useEffect, useRef } from "react";
import logo from "../assets/logo.png";

export function EmptyConversation({
  title,
  children,
  action,
  tour,
  promptReady,
}: {
  title: string;
  children: ReactNode;
  action?: ReactNode;
  tour?: ReactNode;
  promptReady?: boolean;
}) {
  const actionSlot = useRef<HTMLDivElement>(null);
  const guided = Boolean(tour);
  const wasGuided = useRef(guided);
  // Each tour step replaces the focused control, so hand focus to the next action.
  // biome-ignore lint/correctness/useExhaustiveDependencies: refocus when the step changes or the prompt unlocks
  useEffect(() => {
    // Leaving the tour removes the focused button, so that transition also moves focus.
    if (!guided && !wasGuided.current) return;
    const next =
      actionSlot.current?.querySelector("button") ??
      document.getElementById("prompt");
    next?.focus();
    // The prompt stays disabled until Pi is ready, so retry when it unlocks.
    wasGuided.current = guided || document.activeElement !== next;
  }, [guided, title, promptReady]);
  return (
    <div className="grid min-h-full place-items-center px-5 py-10 text-center">
      <div className="max-w-sm">
        <img
          src={logo}
          alt=""
          className="mx-auto mb-4 size-16 opacity-90 drop-shadow-[0_0_18px_oklch(0.82_0.13_200/0.25)]"
        />
        {tour}
        <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
        <p className="mt-1.5 text-sm leading-6 text-muted-foreground">
          {children}
        </p>
        {action && (
          <div ref={actionSlot} className="mt-4 flex justify-center">
            {action}
          </div>
        )}
      </div>
    </div>
  );
}
