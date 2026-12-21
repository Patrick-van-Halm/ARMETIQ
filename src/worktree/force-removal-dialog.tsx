import { type ReactNode, useId } from "react";
import { Button } from "../components/ui/button";
import { Modal } from "../components/ui/modal";

export function ForceRemovalDialog({
  title,
  label,
  message,
  confirmLabel = "Force delete",
  disabled,
  onClose,
  onConfirm,
  children,
}: {
  title: string;
  label?: string;
  message: string;
  confirmLabel?: string;
  disabled?: boolean;
  onClose: () => void;
  onConfirm: () => void;
  children?: ReactNode;
}) {
  const cancelId = useId();
  return (
    <Modal
      open
      title={title}
      onClose={onClose}
      initialFocus={`[id="${cancelId}"]`}
      className="max-h-[85dvh] w-[min(29rem,calc(100%-2rem))]"
    >
      <div className="space-y-3 overflow-auto p-4 text-sm wrap-anywhere">
        {label && (
          <p>
            <strong>{label}</strong>
          </p>
        )}
        <p className="whitespace-pre-line">{message}</p>
        <p>
          Force deletion permanently discards uncommitted changes and untracked
          or ignored files in all affected folders.
        </p>
        {children}
        <div className="flex flex-wrap justify-end gap-2">
          <Button id={cancelId} variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="destructive" disabled={disabled} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
