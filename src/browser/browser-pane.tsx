import {
  ArrowLeft,
  ArrowRight,
  CodeXml,
  Globe2,
  LoaderCircle,
  MonitorSmartphone,
  PenLine,
  RotateCw,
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
import { HoverCard } from "@/components/ui/hover-card";
import { InlineError } from "@/components/ui/inline-error";
import { Input } from "@/components/ui/input";
import { RevealLabel } from "@/components/ui/reveal-label";
import { desktopPreferences } from "../settings/desktop-preferences";
import {
  browserHistory,
  navigateBrowser,
  openBrowserDevTools,
  setBrowserTabLock,
} from "./browser-client";
import {
  BrowserEmulationControls,
  useBrowserEmulation,
} from "./browser-emulation-controls";
import { browserHomePage } from "./browser-home-page";
import { BrowserTabs, useBrowserTabs } from "./browser-tabs";
import type { PageAnnotations } from "./page-annotations";
import { PageAnnotator } from "./page-annotator";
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
            <LoaderCircle className="motion-safe:animate-spin" />
          ) : (
            <PenLine aria-hidden="true" />
          )}
          <span className="hidden @lg:inline">
            {annotating ? "Done marking" : "Annotate"}
          </span>
        </Button>
      </HoverCard>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="Close browser"
        aria-keyshortcuts="Control+B"
        className="group/reveal relative hover:z-10 focus-visible:z-10"
        onClick={onClose}
      >
        <RevealLabel className="pr-9">
          Close browser{" "}
          <span className="font-normal text-muted-foreground">Ctrl+B</span>
        </RevealLabel>
        <X aria-hidden="true" className="relative" />
      </Button>
    </div>
  );
}

export function BrowserPane({
  blocked,
  onClose,
  onManagePresets,
  marks,
  profile,
}: {
  blocked: boolean;
  profile: string;
  onClose: () => void;
  onManagePresets: () => void;
  marks: PageAnnotations;
}) {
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
  return (
    <section
      aria-label="Browser"
      className="@container flex h-full min-h-0 flex-col"
    >
      <UserBrowser
        profile={profile}
        onManagePresets={onManagePresets}
        blocked={blocked}
        onClose={onClose}
        marks={marks}
        onPage={setPage}
      />
      {marks.error && (
        <InlineError
          compact
          className="mx-4 mt-2"
          message="Could not capture this page to annotate it."
          detail={marks.error}
          action={{ label: "Dismiss", onClick: marks.dismissError }}
        />
      )}
      {marks.imageFailed && (
        <p role="status" className="mx-4 mt-2 text-xs text-muted-foreground">
          Could not prepare the screenshot. Your marks can still be sent as
          text.
        </p>
      )}
    </section>
  );
}

type ViewProps = {
  blocked: boolean;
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

function UserBrowser({
  profile,
  onManagePresets,
  blocked,
  onClose,
  marks,
  onPage,
}: ViewProps & { profile: string; onManagePresets: () => void }) {
  const lastUrlKey = `armetiq:browser-last-url:${profile}`;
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

  useEffect(() => {
    // Downloaded-file previews and blobs are temporary, so only web addresses reopen.
    if (/^https?:/.test(currentUrl) && !state?.loading && !error)
      desktopPreferences.write(lastUrlKey, currentUrl);
  }, [lastUrlKey, currentUrl, state?.loading, error]);
  // Reopen the project's last page once; sign-ins persist in its browser profile.
  const restored = useRef(false);
  const tabs = useBrowserTabs();
  // A typed but unsent address belongs to the tab it was typed in.
  const selectedTab = tabs?.find((tab) => tab.active);
  const activeTab = selectedTab?.id;
  const locked = Boolean(selectedTab?.locked);
  useReportPage(
    onPage,
    showPage && !locked ? currentUrl : undefined,
    state?.title,
  );
  const emulation = useBrowserEmulation(activeTab);
  const [previewOpen, setPreviewOpen] = useState(false);
  useBrowserViewport(
    viewport,
    showPage && !blocked && !marks.shot,
    setMessage,
    false,
    emulation.preview,
  );
  const [draftTab, setDraftTab] = useState(activeTab);
  if (draftTab !== activeTab) {
    setDraftTab(activeTab);
    setDraft(null);
  }
  useEffect(() => {
    if (restored.current || !state || !tabs) return;
    restored.current = true;
    if (tabs.length) return;
    const last = desktopPreferences.read(lastUrlKey);
    const start = last || browserHomePage();
    if (!start) return;
    navigateBrowser(start).catch(() =>
      setMessage(
        last
          ? "Could not reopen the last page."
          : "Could not open the home page.",
      ),
    );
  }, [lastUrlKey, state, tabs]);

  useEffect(() => {
    function browserShortcut(event: KeyboardEvent) {
      if (
        !event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        blocked ||
        event.defaultPrevented ||
        hasBrowserOverlay()
      )
        return;
      const key = event.key.toLowerCase();
      if (event.shiftKey && key === "m") {
        event.preventDefault();
        if (!event.repeat) setPreviewOpen((open) => !open);
      } else if (!event.shiftKey && key === "l") {
        event.preventDefault();
        address.current?.focus();
        address.current?.select();
      }
    }
    window.addEventListener("keydown", browserShortcut);
    return () => window.removeEventListener("keydown", browserShortcut);
  }, [blocked]);

  async function open(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!input.trim() || navigating || locked) return;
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
        canAnnotate={showPage && !loading && !locked}
      >
        <div className="flex gap-0.5">
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Back"
            className="group/reveal relative hover:z-10 focus-visible:z-10"
            disabled={!state?.canGoBack || locked}
            onClick={() => void go("back")}
          >
            <RevealLabel side="right" className="pl-9">
              Back
            </RevealLabel>
            <ArrowLeft className="relative" />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Forward"
            className="group/reveal relative hover:z-10 focus-visible:z-10"
            disabled={!state?.canGoForward || locked}
            onClick={() => void go("forward")}
          >
            <RevealLabel side="right" className="pl-9">
              Forward
            </RevealLabel>
            <ArrowRight className="relative" />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Reload"
            className="group/reveal relative hover:z-10 focus-visible:z-10"
            disabled={!currentUrl || loading || locked}
            onClick={() => void go("reload")}
          >
            <RevealLabel side="right" className="pl-9">
              Reload
            </RevealLabel>
            <RotateCw className="relative" />
          </Button>
        </div>
        <div className="order-last flex w-full min-w-0 items-center gap-1 @4xl:order-none @4xl:w-auto @4xl:flex-1">
          <form
            onSubmit={(event) => void open(event)}
            className="flex min-w-0 flex-1 items-center gap-1"
          >
            <HoverCard content="Address or search (Ctrl+L)" side="top">
              <Input
                ref={address}
                type="text"
                aria-label="Address or search"
                aria-keyshortcuts="Control+L"
                placeholder="Search or enter an address"
                spellCheck={false}
                readOnly={locked}
                autoCapitalize="off"
                autoComplete="off"
                className="h-7 text-sm"
                value={input}
                onChange={(event) => setDraft(event.target.value)}
              />
            </HoverCard>
            <Button
              size="sm"
              type="submit"
              disabled={!input.trim() || navigating || locked}
            >
              Go
            </Button>
          </form>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Open DevTools"
            title="Open developer tools"
            disabled={!showPage || loading || locked || Boolean(marks.shot)}
            onClick={() => {
              setMessage("");
              openBrowserDevTools().catch((error: unknown) =>
                setMessage(
                  typeof error === "string"
                    ? error
                    : "Could not open DevTools.",
                ),
              );
            }}
          >
            <CodeXml aria-hidden="true" />
          </Button>
          <Button
            size="icon-sm"
            variant={
              emulation.viewport || emulation.userAgent ? "secondary" : "ghost"
            }
            aria-label="Device preview"
            aria-expanded={previewOpen}
            aria-controls={previewOpen ? "browser-device-preview" : undefined}
            aria-keyshortcuts="Control+Shift+M"
            title="Device preview (Ctrl+Shift+M)"
            onClick={() => setPreviewOpen((open) => !open)}
          >
            <MonitorSmartphone aria-hidden="true" />
          </Button>
        </div>
        {loading && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 bg-primary/70 motion-safe:animate-pulse"
          />
        )}
      </BrowserBar>
      <BrowserTabs
        tabs={tabs ?? []}
        status={message}
        onError={setMessage}
        onNewTab={() => {
          setDraft(null);
          const home = browserHomePage();
          if (home)
            navigateBrowser(home).catch(() =>
              setMessage("Could not open the home page."),
            );
          else address.current?.focus();
        }}
      />
      {locked && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-1.5">
          <p role="status" className="text-sm text-muted-foreground">
            The agent is working on this tab.
          </p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setMessage("");
              setBrowserTabLock("take_over").catch((error: unknown) =>
                setMessage(
                  typeof error === "string"
                    ? error
                    : "Could not take control of this tab.",
                ),
              );
            }}
          >
            Take control
          </Button>
        </div>
      )}
      {previewOpen && (
        <BrowserEmulationControls
          controls={emulation}
          onManagePresets={onManagePresets}
          disabledReason={
            locked
              ? "Take control to change the preview."
              : activeTab === undefined
                ? "Open a tab to preview it."
                : marks.shot
                  ? "Finish annotating to change the preview."
                  : undefined
          }
        />
      )}
      <div
        ref={viewport}
        aria-busy={loading}
        className={`relative grid min-h-0 min-w-0 flex-1 place-items-center overflow-auto${emulation.viewport ? " bg-muted" : ""}`}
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
