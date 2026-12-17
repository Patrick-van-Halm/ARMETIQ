import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { InlineError } from "@/components/ui/inline-error";
import { EntryNameDialog } from "./entry-name-dialog";
import type { Actions } from "./file-actions";

export function FileActionFeedback({
  actions,
  focusRoot,
}: {
  actions: Actions;
  focusRoot: () => void;
}) {
  const { clipboard, deleting, error, pending } = actions;
  const deleteKind = deleting?.item.dir ? "folder" : "file";
  const restoreFocus = (event: Event) => {
    event.preventDefault();
    const previous = actions.returnFocus.current;
    if (previous?.isConnected && !pending) previous.focus();
    else focusRoot();
  };
  return (
    <>
      <div
        role="status"
        className="px-2 text-xs break-all text-muted-foreground not-empty:py-1"
      >
        {pending ??
          (clipboard && `Ready to ${clipboard.action}: ${clipboard.item.path}`)}
      </div>
      {error && (
        <div className="px-1 py-1.5">
          <InlineError
            compact
            {...error}
            action={{ label: "Dismiss", onClick: actions.dismissError }}
          />
        </div>
      )}
      <Dialog
        open={Boolean(deleting)}
        onOpenChange={(open) => {
          if (!open) actions.setDeleting(undefined);
        }}
      >
        <DialogContent
          showCloseButton={false}
          role="alertdialog"
          onCloseAutoFocus={restoreFocus}
        >
          <DialogHeader>
            <DialogTitle>
              {deleting?.permanent ? "Permanently delete" : "Delete"}{" "}
              {deleteKind}?
            </DialogTitle>
            <DialogDescription className="wrap-anywhere">
              <span className="font-medium whitespace-pre-wrap text-foreground">
                “{deleting?.item.path}”
              </span>
              {deleting?.permanent ? (
                <>
                  {
                    " could not be moved to the Recycle Bin. Permanently deleting it"
                  }
                  {deleting.item.dir ? " and all its contents" : ""} cannot be
                  undone.
                </>
              ) : (
                <>
                  {deleting?.item.dir ? " and all its contents" : ""} will be
                  removed. Local Windows drives use the Recycle Bin when
                  supported. On other drives, deletion is permanent.
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                if (!deleting) return;
                actions.setDeleting(undefined);
                void actions.mutate(
                  deleting.permanent ? "delete" : "trash",
                  deleting.item,
                );
              }}
            >
              {deleting?.permanent ? "Delete permanently" : "Delete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <EntryNameDialog
        naming={actions.naming}
        onCancel={() => actions.setNaming(undefined)}
        onSubmit={({ kind, item }, name) => {
          actions.setNaming(undefined);
          void actions.mutate(kind, item, name);
        }}
        onCloseAutoFocus={restoreFocus}
      />
    </>
  );
}
