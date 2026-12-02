import { type ReactNode, useEffect, useMemo } from "react";
import { toast } from "sonner";
import { Button } from "./button";
import { Toaster } from "./sonner";

export type ToastOptions = {
  id: string;
  message: string;
  detail?: string | undefined;
  tone?: "error" | "info" | undefined;
  action?:
    | { label: string; onClick: () => void; disabled?: boolean | undefined }
    | undefined;
  /** Stays until resolved or dismissed instead of timing out. */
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
  const isError = tone !== "info";
  const toasterId = openDialogs > 0 ? modalToaster : undefined;
  (isError ? toast.error : toast.info)(message, {
    id,
    description: detail,
    duration: sticky ? Number.POSITIVE_INFINITY : isError ? 10_000 : 5_000,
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
