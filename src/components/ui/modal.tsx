import { X } from "lucide-react";
import type { KeyboardEventHandler, ReactNode } from "react";
import { Button } from "./button";
import { Dialog, DialogContent, DialogTitle } from "./dialog";
import { Kbd } from "./kbd";
import { ModalToaster } from "./toast";

/** ARMETIQ's dialog frame: a shadcn Dialog with a titled header and a labeled Close button. */
export function Modal({
  id,
  title,
  open,
  onClose,
  closeDisabled = false,
  initialFocus,
  onKeyDown,
  onCloseAutoFocus,
  className,
  children,
}: {
  id?: string;
  title: string;
  open: boolean;
  onClose: () => void;
  closeDisabled?: boolean;
  initialFocus?: string;
  onKeyDown?: KeyboardEventHandler<HTMLDivElement>;
  onCloseAutoFocus?: (event: Event) => void;
  className: string;
  children: ReactNode;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !closeDisabled) onClose();
      }}
    >
      <DialogContent
        id={id}
        showCloseButton={false}
        aria-describedby={undefined}
        className={`flex max-w-none flex-col gap-0 overflow-hidden rounded-xl border border-border bg-background p-0 text-foreground shadow-2xl ring-0 sm:max-w-none ${className}`}
        onOpenAutoFocus={(event) => {
          if (!initialFocus) return;
          const target = event.currentTarget;
          if (!(target instanceof HTMLElement)) return;
          const node = target.querySelector<HTMLElement>(initialFocus);
          if (!node) return;
          event.preventDefault();
          node.focus();
        }}
        onEscapeKeyDown={(event) => {
          if (closeDisabled) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          // Toasts sit outside the dialog; using one must not close it.
          const target = event.target;
          if (
            closeDisabled ||
            (target instanceof Element &&
              target.closest("[data-sonner-toaster]"))
          )
            event.preventDefault();
        }}
        onKeyDown={onKeyDown}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-border px-4">
          <DialogTitle className="text-sm font-semibold">{title}</DialogTitle>
          <Button
            variant="ghost"
            size="sm"
            aria-label={`Close ${title.toLowerCase()}`}
            aria-keyshortcuts="Escape"
            disabled={closeDisabled}
            onClick={onClose}
          >
            <X aria-hidden="true" />
            <span className="leading-none">Close</span>
            <Kbd>Esc</Kbd>
          </Button>
        </header>
        <div className="flex min-h-0 flex-1 flex-col">{children}</div>
        <ModalToaster />
      </DialogContent>
    </Dialog>
  );
}
