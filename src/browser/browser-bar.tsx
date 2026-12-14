import { Globe2, LoaderCircle, PenLine, TriangleAlert, X } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { HoverCard } from "@/components/ui/hover-card";
import type { PageAnnotations } from "./page-annotations";

export function BrowserPlaceholder({
  error,
  loadingLabel,
}: {
  error: string;
  loadingLabel: string;
}) {
  return (
    <div className="max-w-sm space-y-2 p-4 text-center">
      {error ? (
        <>
          <TriangleAlert
            aria-hidden="true"
            className="mx-auto size-5 text-destructive"
          />
          <p role="alert" className="break-words text-sm text-foreground">
            {error}
          </p>
          <p className="text-xs text-muted-foreground">
            Try another address or search above.
          </p>
        </>
      ) : loadingLabel ? (
        <p
          role="status"
          className="flex items-center justify-center gap-2 text-sm text-muted-foreground"
        >
          <LoaderCircle
            aria-hidden="true"
            className="size-4 motion-safe:animate-spin"
          />
          {loadingLabel}
        </p>
      ) : (
        <>
          <Globe2
            aria-hidden="true"
            className="mx-auto size-6 text-muted-foreground"
          />
          <p className="text-sm font-medium">Browse the web</p>
          <p className="text-xs text-muted-foreground">
            Enter a web address or search above to get started.
          </p>
        </>
      )}
    </div>
  );
}

export function BrowserNavButton({
  label,
  children,
  ...props
}: { label: string } & Omit<ComponentProps<typeof Button>, "aria-label">) {
  return (
    <HoverCard content={label} align="start">
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={label}
        className="relative"
        {...props}
      >
        {children}
      </Button>
    </HoverCard>
  );
}

export function BrowserBar({
  children,
  onClose,
  marks,
  canAnnotate,
}: {
  children: ReactNode;
  onClose: () => void;
  marks: PageAnnotations;
  canAnnotate: boolean;
}) {
  const annotating = Boolean(marks.shot);
  return (
    <div className="relative flex min-h-12 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-2 py-1.5">
      {children}
      <HoverCard
        content={
          annotating
            ? "Back to the live page (Esc)"
            : "Mark parts of this page to discuss (Ctrl+Shift+A)"
        }
        side="top"
        align="end"
      >
        <Button
          size="sm"
          variant={annotating ? "secondary" : "ghost"}
          className="ml-auto"
          aria-pressed={annotating}
          aria-keyshortcuts="Control+Shift+A"
          aria-label={annotating ? "Done marking" : "Annotate"}
          disabled={!annotating && (!canAnnotate || marks.capturing)}
          onClick={annotating ? marks.stop : marks.start}
        >
          {marks.capturing ? (
            <LoaderCircle
              aria-hidden="true"
              className="motion-safe:animate-spin"
            />
          ) : (
            <PenLine aria-hidden="true" />
          )}
          <span className="hidden @lg:inline">
            {annotating ? "Done marking" : "Annotate"}
          </span>
        </Button>
      </HoverCard>
      <HoverCard
        content={
          <>
            Close browser{" "}
            <span className="font-normal text-muted-foreground">Ctrl+B</span>
          </>
        }
        align="end"
      >
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Close browser"
          aria-keyshortcuts="Control+B"
          className="relative"
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </Button>
      </HoverCard>
    </div>
  );
}
