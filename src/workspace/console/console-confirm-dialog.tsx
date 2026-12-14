import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { ConsoleTab } from "./console-layout";

export type Confirmation = { tab: ConsoleTab; operation: "close" | "restart" };

export function ConsoleConfirmDialog({
  confirmation,
  pending,
  problem,
  onCancel,
  onConfirm,
}: {
  confirmation: Confirmation;
  pending: boolean;
  problem: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onCancel();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {confirmation.operation === "close"
              ? "Close running terminal?"
              : "Restart running terminal?"}
          </DialogTitle>
          <DialogDescription>
            This stops the current{" "}
            {confirmation.tab.task
              ? "task"
              : "shell and any processes it is running"}
            .
          </DialogDescription>
        </DialogHeader>
        {problem && (
          <p role="alert" className="text-sm text-destructive">
            {problem}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={onCancel}>
            Cancel
          </Button>
          <Button variant="destructive" disabled={pending} onClick={onConfirm}>
            {confirmation.operation === "close"
              ? "Stop and close"
              : pending
                ? "Restarting…"
                : confirmation.tab.task
                  ? "Stop and rerun"
                  : "Stop and restart"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
