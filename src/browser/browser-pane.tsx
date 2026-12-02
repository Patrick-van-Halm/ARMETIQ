import {
  ArrowLeft,
  ArrowRight,
  ClipboardCopy,
  Globe2,
  LoaderCircle,
  RotateCw,
  TriangleAlert,
} from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { browserHistory, navigateBrowser } from "./browser-client";
import { useBrowserState } from "./use-browser-state";
import { hasBrowserOverlay, useBrowserViewport } from "./use-browser-viewport";

function BrowserPlaceholder({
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

export function BrowserPane({ blocked }: { blocked: boolean }) {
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
  useBrowserViewport(viewport, showPage && !blocked, setMessage);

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
      aria-label="Browser"
      className="@container flex h-full min-h-0 min-w-0 flex-col bg-background"
    >
      <div className="relative flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border bg-card px-2 py-1.5">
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
        <div className="flex w-full min-w-0 items-center gap-1 @xs:w-auto @xs:flex-1">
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
      </div>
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
        className="grid min-h-0 min-w-0 flex-1 place-items-center overflow-auto"
      >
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
