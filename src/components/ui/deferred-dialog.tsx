import { type ComponentType, lazy, type ReactNode, Suspense } from "react";
import { InlineError } from "./inline-error";
import { Modal } from "./modal";

type DialogProps = { onClose: () => void; open?: boolean };

function DialogLoadError({
  title,
  onClose,
  open = true,
}: DialogProps & { title: string }) {
  return (
    <Modal
      title={title}
      open={open}
      onClose={onClose}
      className="w-[min(28rem,calc(100vw-2rem))]"
    >
      <div className="p-4">
        <InlineError message="Could not load this dialog. Restart ARMETIQ and try again." />
      </div>
    </Modal>
  );
}

export function lazyDialog<Props extends DialogProps>(
  title: string,
  load: () => Promise<ComponentType<Props>>,
) {
  return lazy<ComponentType<Props>>(() =>
    load().then(
      (component) => ({ default: component }),
      () => ({
        default: (props: Props) => <DialogLoadError title={title} {...props} />,
      }),
    ),
  );
}

export function DeferredDialog({
  children,
  showLoading = true,
}: {
  children: ReactNode;
  showLoading?: boolean;
}) {
  return (
    <Suspense
      fallback={
        showLoading && (
          <p
            role="status"
            className="fixed right-4 bottom-4 z-50 rounded-md border border-border bg-background px-3 py-2 text-sm shadow-sm"
          >
            Loading dialog…
          </p>
        )
      }
    >
      {children}
    </Suspense>
  );
}
