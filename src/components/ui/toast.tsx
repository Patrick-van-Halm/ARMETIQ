import { type CSSProperties, type ReactNode, useEffect, useMemo } from "react";
import { toast } from "sonner";
import { recordActivity } from "../../desktop/activity";
import { Button } from "./button";
import { Toaster } from "./sonner";

export type ToastOptions = {
  id: string;
  message: string;
  detail?: string | undefined;
  /** Errors stay until acknowledged; success and info time out. */
  tone: "error" | "success" | "info";
  action?:
    | { label: string; onClick: () => void; disabled?: boolean | undefined }
    | undefined;
  /** Stays until resolved or dismissed instead of timing out. Errors always stay. */
  sticky?: boolean | undefined;
  /** Set false when the toast holds the only way to recover. */
  dismissible?: boolean | undefined;
  onClose?: (() => void) | undefined;
};

const modalToaster = "modal";

// An open dialog hides the rest of the page from assistive technology and blocks
// pointer input there, so toasts raised meanwhile go to the dialog's own toaster.
let openDialogs = 0;

function show(options: ToastOptions) {
  const { id, message, detail, tone, action, sticky, dismissible, onClose } =
    options;
  const isError = tone === "error";
  // Never persist details, command output or user-supplied prompt text.
  if (tone !== "success" || !id.startsWith("copy"))
    recordActivity(message.slice(0, 200));
  const toasterId = openDialogs > 0 ? modalToaster : undefined;
  // Errors need acknowledgement, so only info toasts time out.
  const duration = sticky || isError ? Number.POSITIVE_INFINITY : 5_000;
  toast[tone](message, {
    id,
    description: detail,
    duration,
    ...(Number.isFinite(duration)
      ? {
          className: "toast-timed",
          style: { "--toast-duration": `${duration}ms` } as CSSProperties,
        }
      : {}),
    dismissible: dismissible !== false,
    closeButton: dismissible !== false,
    ...(toasterId ? { toasterId } : {}),
    ...(action
      ? {
          // A component action, unlike Sonner's built-in one, can be disabled and
          // leaves dismissal to the caller.
          action: (
            <Button
              variant="outline"
              size="sm"
              className="ml-auto"
              disabled={action.disabled}
              onClick={action.onClick}
            >
              {action.label}
            </Button>
          ),
        }
      : {}),
    ...(onClose ? { onDismiss: onClose, onAutoClose: onClose } : {}),
  });
}

function dismiss(id: string) {
  toast.dismiss(id);
}

export function useToast() {
  return useMemo(() => ({ show, dismiss }), []);
}

const toasterClass =
  "[&_[data-sonner-toast]]:pointer-events-auto [&_[data-sonner-toast]_[data-description]]:text-muted-foreground";

export function ToastProvider({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <Toaster
        position="bottom-right"
        visibleToasts={4}
        className={toasterClass}
      />
    </>
  );
}

/** Renders inside a dialog, where the app's main toaster is hidden and inert. */
export function ModalToaster() {
  useEffect(() => {
    openDialogs += 1;
    return () => {
      openDialogs -= 1;
    };
  }, []);
  return (
    <Toaster
      id={modalToaster}
      position="bottom-right"
      visibleToasts={4}
      className={toasterClass}
    />
  );
}
