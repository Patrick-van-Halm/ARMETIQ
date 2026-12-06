import {
  ArrowLeft,
  ArrowRight,
  ClipboardCopy,
  Globe2,
  LoaderCircle,
  PenLine,
  RotateCw,
  Shield,
  TriangleAlert,
  X,
} from "lucide-react";
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/inline-error";
import { Input } from "@/components/ui/input";
import type { DiscussContext } from "../conversation/discuss-composer";
import { browserHistory, navigateBrowser } from "./browser-client";
import {
  annotationContext,
  type PageAnnotations,
  usePageAnnotations,
} from "./page-annotations";
import { PageAnnotator } from "./page-annotator";
import { useBrowserState } from "./use-browser-state";
import { hasBrowserOverlay, useBrowserViewport } from "./use-browser-viewport";

function BrowserPlaceholder({
  error,
  loadingLabel,
  recovery = "Try another address or search above.",
}: {
  error: string;
  loadingLabel: string;
  recovery?: string;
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
          <p className="text-xs text-muted-foreground">{recovery}</p>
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

function CopyMarkdownButton({
  disabled,
  setMessage,
}: {
  disabled: boolean;
  setMessage: (message: string) => void;
}) {
  const [copying, setCopying] = useState(false);

  async function copyMarkdown() {
    setMessage("");
    setCopying(true);
    try {
      const { readBrowserMarkdown } = await import("./browser-markdown");
      const { markdown, truncated } = await readBrowserMarkdown();
      if (!markdown) {
        setMessage("This page has no content to copy.");
        return;
      }
      await navigator.clipboard.writeText(markdown);
      setMessage(
        truncated
          ? "Copied part of the page as Markdown."
          : "Copied as Markdown.",
      );
    } catch {
      setMessage("Could not copy this page as Markdown.");
    } finally {
      setCopying(false);
    }
  }

  return (
    <Button
      size="sm"
      variant="ghost"
      aria-label="Copy Markdown"
      title="Copy Markdown"
      onClick={() => void copyMarkdown()}
      disabled={disabled || copying}
    >
      {copying ? (
        <LoaderCircle className="motion-safe:animate-spin" />
      ) : (
        <ClipboardCopy />
      )}
      <span className="hidden @lg:inline">Copy Markdown</span>
    </Button>
  );
}

function BrowserBar({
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
      <Button
        size="sm"
        variant={annotating ? "secondary" : "ghost"}
        className="ml-auto"
        aria-pressed={annotating}
        aria-keyshortcuts="Control+Shift+A"
        title={
          annotating
            ? "Back to the live page (Esc)"
            : "Mark parts of this page to discuss (Ctrl+Shift+A)"
        }
        disabled={!annotating && (!canAnnotate || marks.capturing)}
        onClick={annotating ? marks.stop : marks.start}
      >
        {marks.capturing ? (
          <LoaderCircle className="motion-safe:animate-spin" />
        ) : (
          <PenLine aria-hidden="true" />
        )}
        <span className="hidden @lg:inline">
          {annotating ? "Done marking" : "Annotate"}
        </span>
      </Button>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="Close browser"
        title="Close browser (Ctrl+B)"
        onClick={onClose}
      >
        <X aria-hidden="true" />
      </Button>
    </div>
  );
}

export function BrowserPane({
  blocked,
  research,
  onSelectView,
  onClose,
  composer,
}: {
  blocked: boolean;
  research: boolean;
  onSelectView: (research: boolean) => void;
  onClose: () => void;
  composer: (context: DiscussContext) => ReactNode;
}) {
  const marks = usePageAnnotations(research);
  const [page, setPage] = useState<{ url: string; title: string } | null>(null);
  const { shot, start, stop } = marks;
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (blocked || event.defaultPrevented || hasBrowserOverlay()) return;
      const key = event.key.toLowerCase();
      if (event.ctrlKey && event.shiftKey && !event.altKey && key === "a") {
        event.preventDefault();
        if (shot) stop();
        else if (page) start();
      } else if (
        key === "escape" &&
        shot &&
        !(event.target instanceof HTMLTextAreaElement)
      ) {
        event.preventDefault();
        stop();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [blocked, shot, page, start, stop]);
  const views = (
    <fieldset aria-label="Browser view" className="flex shrink-0 gap-1">
      <Button
        size="sm"
        variant={research ? "ghost" : "secondary"}
        aria-pressed={!research}
        onClick={() => {
          // The two browsers show different pages, so marks don't carry over.
          if (research) stop();
          onSelectView(false);
        }}
      >
        My browser
      </Button>
      <Button
        size="sm"
        variant={research ? "secondary" : "ghost"}
        aria-pressed={research}
        onClick={() => {
          if (!research) stop();
          onSelectView(true);
        }}
      >
        <Shield aria-hidden="true" />
        Research
      </Button>
    </fieldset>
  );
  return (
    <section
      aria-label="Browser"
      className="@container flex h-full min-h-0 flex-col"
    >
      {research ? (
        <ResearchView
          blocked={blocked}
          bar={views}
          onClose={onClose}
          marks={marks}
          onPage={setPage}
        />
      ) : (
        <UserBrowser
          blocked={blocked}
          bar={views}
          onClose={onClose}
          marks={marks}
          onPage={setPage}
        />
      )}
      {marks.error && (
        <InlineError
          compact
          className="mx-4 mt-2"
          message="Could not capture this page to annotate it."
          detail={marks.error}
          action={{ label: "Dismiss", onClick: marks.dismissError }}
        />
      )}
      {composer({
        source: "the browser",
        items: annotationContext(page, shot, marks.annotations),
        images: marks.images,
        hint: shot
          ? "Drag to mark an area or click to drop a pin, then ask about it."
          : "Annotate the page to point at parts of it, or just ask about it.",
      })}
    </section>
  );
}

type ViewProps = {
  blocked: boolean;
  bar: ReactNode;
  onClose: () => void;
  marks: PageAnnotations;
  onPage: (page: { url: string; title: string } | null) => void;
};

/** Reports the shown page so the composer can mention it. */
function useReportPage(
  onPage: ViewProps["onPage"],
  url: string | undefined,
  title: string | undefined,
) {
  useEffect(() => {
    onPage(url ? { url, title: title ?? "" } : null);
  }, [onPage, url, title]);
}

function ResearchView({ blocked, bar, onClose, marks, onPage }: ViewProps) {
  const { state, unavailable } = useBrowserState(true, true);
  const [layoutError, setLayoutError] = useState("");
  const viewport = useRef<HTMLDivElement>(null);
  const error = state?.error || unavailable;
  const showPage = Boolean(state?.url && !error && !layoutError);
  useBrowserViewport(
    viewport,
    showPage && !blocked && !marks.shot,
    setLayoutError,
    true,
  );
  useReportPage(onPage, showPage ? state?.url : undefined, state?.title);

  return (
    <>
      <BrowserBar
        onClose={onClose}
        marks={marks}
        canAnnotate={showPage && !state?.loading}
      >
        {bar}
        <div className="flex min-w-0 flex-1 items-baseline gap-x-3 text-xs">
          <span className="shrink-0 font-medium">Read-only</span>
          <span
            className="min-w-0 flex-1 truncate text-muted-foreground"
            title={state?.url}
          >
            {state?.url || "Public pages opened by the agent"}
          </span>
          {state?.loading && (
            <span role="status" className="shrink-0 text-muted-foreground">
              Loading page…
            </span>
          )}
        </div>
      </BrowserBar>
      <div
        ref={viewport}
        aria-busy={state?.loading}
        className="relative grid min-h-0 min-w-0 flex-1 place-items-center overflow-hidden"
      >
        {marks.shot && <PageAnnotator marks={marks} />}
        {!showPage &&
          (error || layoutError || !state ? (
            <BrowserPlaceholder
              error={error || layoutError}
              loadingLabel="Opening research view…"
              recovery="Ask the agent to try a different public page."
            />
          ) : (
            <p className="max-w-sm p-4 text-center text-sm text-muted-foreground">
              Ask the agent to research something online. Pages it opens will
              appear here.
            </p>
          ))}
      </div>
    </>
  );
}

function UserBrowser({ blocked, bar, onClose, marks, onPage }: ViewProps) {
  const { state, unavailable } = useBrowserState();
  const [draft, setDraft] = useState<string | null>(null);
  const [navigating, setNavigating] = useState(false);
  const [message, setMessage] = useState("");
  const viewport = useRef<HTMLDivElement>(null);
  const address = useRef<HTMLInputElement>(null);
  const currentUrl = state?.url === "about:blank" ? "" : (state?.url ?? "");
  const input = draft ?? currentUrl;
  const loading = navigating || Boolean(state?.loading);
  const error = state?.error || unavailable;
  const showPage = Boolean(currentUrl && !error);
  useBrowserViewport(viewport, showPage && !blocked && !marks.shot, setMessage);
  useReportPage(onPage, showPage ? currentUrl : undefined, state?.title);

  useEffect(() => {
    function focusAddress(event: KeyboardEvent) {
      if (
        event.ctrlKey &&
        !event.altKey &&
        !event.metaKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "l" &&
        !blocked &&
        !event.defaultPrevented &&
        !hasBrowserOverlay()
      ) {
        event.preventDefault();
        address.current?.focus();
        address.current?.select();
      }
    }
    window.addEventListener("keydown", focusAddress);
    return () => window.removeEventListener("keydown", focusAddress);
  }, [blocked]);

  async function open(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!input.trim() || navigating) return;
    setMessage("");
    setNavigating(true);
    try {
      await navigateBrowser(input.trim());
      setDraft(null);
    } catch (error) {
      setMessage(
        typeof error === "string" ? error : "Could not open that address.",
      );
    } finally {
      setNavigating(false);
    }
  }

  async function go(action: "back" | "forward" | "reload") {
    setMessage("");
    try {
      await browserHistory(action);
      setDraft(null);
    } catch (error) {
      setMessage(typeof error === "string" ? error : "Could not change pages.");
    }
  }

  return (
    <section
      aria-label="My browser"
      className="flex flex-1 min-h-0 min-w-0 flex-col bg-background"
    >
      <BrowserBar
        onClose={onClose}
        marks={marks}
        canAnnotate={showPage && !loading}
      >
        {bar}
        <div className="flex gap-0.5">
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Back"
            title="Back"
            disabled={!state?.canGoBack}
            onClick={() => void go("back")}
          >
            <ArrowLeft />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Forward"
            title="Forward"
            disabled={!state?.canGoForward}
            onClick={() => void go("forward")}
          >
            <ArrowRight />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Reload"
            title="Reload"
            disabled={!currentUrl || loading}
            onClick={() => void go("reload")}
          >
            <RotateCw />
          </Button>
        </div>
        <div className="order-last flex w-full min-w-0 items-center gap-1 @2xl:order-none @2xl:w-auto @2xl:flex-1">
          <form
            onSubmit={(event) => void open(event)}
            className="flex min-w-0 flex-1 items-center gap-1"
          >
            <Input
              ref={address}
              type="text"
              aria-label="Address or search"
              aria-keyshortcuts="Control+L"
              title="Address or search (Ctrl+L)"
              placeholder="Search or enter an address"
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
              className="h-7 text-sm"
              value={input}
              onChange={(event) => setDraft(event.target.value)}
            />
            <Button
              size="sm"
              type="submit"
              disabled={!input.trim() || navigating}
            >
              Go
            </Button>
          </form>
          <CopyMarkdownButton
            disabled={!showPage || loading}
            setMessage={setMessage}
          />
        </div>
        {loading && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 bg-primary/70 motion-safe:animate-pulse"
          />
        )}
      </BrowserBar>
      <div className="flex h-7 shrink-0 items-center justify-between gap-2 border-b border-border px-3 text-xs text-muted-foreground">
        <span className="truncate" title={state?.title}>
          {showPage ? state?.title || "Web page" : "Browser"}
        </span>
        <span role="status" className="truncate" title={message}>
          {message || (loading && showPage ? "Loading page…" : "")}
        </span>
      </div>
      <div
        ref={viewport}
        aria-busy={loading}
        className="relative grid min-h-0 min-w-0 flex-1 place-items-center overflow-auto"
      >
        {marks.shot && <PageAnnotator marks={marks} />}
        {!showPage && (
          <BrowserPlaceholder
            error={error}
            loadingLabel={
              loading ? "Loading page…" : !state ? "Opening browser…" : ""
            }
          />
        )}
      </div>
    </section>
  );
}
