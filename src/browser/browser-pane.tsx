import {
  ArrowLeft,
  ArrowRight,
  CodeXml,
  Ellipsis,
  ListPlus,
  MonitorSmartphone,
  RotateCw,
  Search,
} from "lucide-react";
import {
  type FormEvent,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { ExtendingText } from "@/components/ui/extending-text";
import { HoverCard } from "@/components/ui/hover-card";
import { InlineError } from "@/components/ui/inline-error";
import { Input } from "@/components/ui/input";
import { desktopPreferences } from "../settings/desktop-preferences";
import type { TodoCapture } from "../todos/todo-capture";
import {
  BrowserBar,
  BrowserNavButton,
  BrowserPlaceholder,
} from "./browser-bar";
import {
  browserHistory,
  changeBrowserTab,
  listenToBrowserShortcuts,
  navigateBrowser,
  openBrowserDevTools,
  reopenBrowserTab,
  restoreBrowser,
  setBrowserTabLock,
} from "./browser-client";
import {
  BrowserEmulationControls,
  useBrowserEmulation,
} from "./browser-emulation-controls";
import { browserHomePage } from "./browser-home-page";
import { BrowserFindBar, BrowserPageActions } from "./browser-page-actions";
import { BrowserTabs, useBrowserTabs } from "./browser-tabs";
import { takeDevUrl, useDevSuggestions } from "./browser-workspace";
import type { PageAnnotations } from "./page-annotations";
import { PageAnnotator } from "./page-annotator";
import { useBrowserState } from "./use-browser-state";
import { hasBrowserOverlay, useBrowserViewport } from "./use-browser-viewport";
import { isWebHref } from "./web-links";

export function BrowserPane({
  blocked,
  onClose,
  onManagePresets,
  onCaptureTodo,
  marks,
  profile,
}: {
  blocked: boolean;
  profile: string;
  onClose: () => void;
  onManagePresets: () => void;
  onCaptureTodo?: ((capture: TodoCapture) => void) | undefined;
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
        onCaptureTodo={onCaptureTodo}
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

type BrowserCapture = ((capture: TodoCapture) => void) | undefined;

type ViewProps = {
  blocked: boolean;
  onClose: () => void;
  marks: PageAnnotations;
  onPage: (page: { url: string; title: string } | null) => void;
  onCaptureTodo: BrowserCapture;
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
  onCaptureTodo,
}: ViewProps & { profile: string; onManagePresets: () => void }) {
  const { state, unavailable } = useBrowserState();
  const [restored, setRestored] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const findButton = useRef<HTMLButtonElement>(null);
  const { urls: developmentUrls, queued: queuedDevUrl } =
    useDevSuggestions(profile);
  const [draft, setDraft] = useState<string | null>(null);
  const [navigating, setNavigating] = useState(false);
  const [message, setMessage] = useState("");
  const viewport = useRef<HTMLDivElement>(null);
  const address = useRef<HTMLInputElement>(null);
  const currentUrl = state?.url === "about:blank" ? "" : (state?.url ?? "");
  const input = draft ?? currentUrl;
  const loading =
    navigating || (!restored && !unavailable) || Boolean(state?.loading);
  const error = state?.error || unavailable;
  const showPage = Boolean(currentUrl && !error);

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
    let active = true;
    const last = desktopPreferences.read(`armetiq:browser-last-url:${profile}`);
    void restoreBrowser(profile, last || browserHomePage()).then(
      () => {
        if (active) setRestored(true);
      },
      () => {
        if (!active) return;
        setRestored(true);
        setMessage("Could not restore this workspace’s browser tabs.");
      },
    );
    return () => {
      active = false;
    };
  }, [profile]);

  const openQueuedDevUrl = useEffectEvent(() => {
    const url = takeDevUrl(profile);
    if (url) void openAddress(url, true);
  });
  useEffect(() => {
    if (queuedDevUrl && restored && !blocked && !unavailable)
      openQueuedDevUrl();
  }, [queuedDevUrl, restored, blocked, unavailable]);

  async function reopen() {
    if (!restored || blocked || hasBrowserOverlay()) return;
    try {
      setMessage((await reopenBrowserTab()) ? "" : "No recently closed tabs.");
    } catch (error) {
      setMessage(typeof error === "string" ? error : "Could not reopen a tab.");
    }
  }
  const handleReopen = useEffectEvent(() => void reopen());
  const canFind = showPage && !locked && !marks.shot && !loading;
  const openFind = useEffectEvent(() => {
    if (!canFind || blocked || hasBrowserOverlay()) return;
    if (findOpen)
      document
        .querySelector<HTMLInputElement>('[aria-label="Find text in page"]')
        ?.select();
    else setFindOpen(true);
  });

  useEffect(() => {
    let active = true;
    const subscription = listenToBrowserShortcuts((action) => {
      if (!active) return;
      if (action === "find") openFind();
      else handleReopen();
    });
    void subscription.catch(() => undefined);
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
      } else if (event.shiftKey && key === "t") {
        event.preventDefault();
        if (!event.repeat) handleReopen();
      } else if (!event.shiftKey && key === "f" && canFind) {
        event.preventDefault();
        openFind();
      } else if (!event.shiftKey && key === "l") {
        event.preventDefault();
        address.current?.focus();
        address.current?.select();
      }
    }
    window.addEventListener("keydown", browserShortcut);
    return () => {
      active = false;
      window.removeEventListener("keydown", browserShortcut);
      void subscription.then((stop) => stop()).catch(() => undefined);
    };
  }, [blocked, canFind]);

  async function openAddress(url: string, newTab = false) {
    if (!url.trim() || (!newTab && (locked || !restored))) return;
    setMessage("");
    setNavigating(true);
    try {
      await navigateBrowser(url.trim(), false, false, newTab);
      setDraft(null);
    } catch (error) {
      setMessage(
        typeof error === "string" ? error : "Could not open that address.",
      );
    } finally {
      setNavigating(false);
    }
  }

  function open(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!navigating) void openAddress(input);
  }

  async function newTab() {
    if (!restored) return;
    const home = browserHomePage();
    if (home) await openAddress(home, true);
    else {
      try {
        setMessage("");
        await changeBrowserTab("new");
        address.current?.focus();
      } catch (error) {
        setMessage(
          typeof error === "string" ? error : "Could not open a new tab.",
        );
      }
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
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-background"
    >
      <BrowserBar
        onClose={onClose}
        marks={marks}
        canAnnotate={showPage && !loading && !locked}
      >
        <div className="flex gap-0.5">
          <BrowserNavButton
            label="Back"
            disabled={!state?.canGoBack || locked}
            onClick={() => void go("back")}
          >
            <ArrowLeft aria-hidden="true" />
          </BrowserNavButton>
          <BrowserNavButton
            label="Forward"
            disabled={!state?.canGoForward || locked}
            onClick={() => void go("forward")}
          >
            <ArrowRight aria-hidden="true" />
          </BrowserNavButton>
          <BrowserNavButton
            label="Reload"
            disabled={!currentUrl || loading || locked}
            onClick={() => void go("reload")}
          >
            <RotateCw aria-hidden="true" />
          </BrowserNavButton>
        </div>
        <div className="order-last flex w-full min-w-0 items-center gap-1 @4xl:order-none @4xl:w-auto @4xl:flex-1">
          <form
            onSubmit={open}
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
          <HoverCard
            content={
              <>
                Find in page{" "}
                <span className="font-normal text-muted-foreground">
                  Ctrl+F
                </span>
              </>
            }
            align="end"
          >
            <Button
              ref={findButton}
              size="icon-sm"
              variant={findOpen ? "secondary" : "ghost"}
              aria-label="Find in page"
              aria-keyshortcuts="Control+F"
              className="relative"
              aria-expanded={findOpen}
              disabled={!canFind}
              onClick={() => setFindOpen((value) => !value)}
            >
              <Search aria-hidden="true" />
            </Button>
          </HoverCard>
          <HoverCard content={"Page actions and permissions"} align="end">
            <Button
              size="icon-sm"
              variant={actionsOpen ? "secondary" : "ghost"}
              aria-label="Page actions and permissions"
              className="relative"
              aria-expanded={actionsOpen}
              aria-controls={actionsOpen ? "browser-page-actions" : undefined}
              onClick={() => setActionsOpen((value) => !value)}
            >
              <Ellipsis aria-hidden="true" />
            </Button>
          </HoverCard>
          <HoverCard content={"Open developer tools"} align="end">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Open DevTools"
              className="relative"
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
          </HoverCard>
          <HoverCard
            content={
              <>
                Device preview{" "}
                <span className="font-normal text-muted-foreground">
                  Ctrl+Shift+M
                </span>
              </>
            }
            align="end"
          >
            <Button
              size="icon-sm"
              variant={
                emulation.viewport || emulation.userAgent
                  ? "secondary"
                  : "ghost"
              }
              aria-label="Device preview"
              aria-expanded={previewOpen}
              aria-controls={previewOpen ? "browser-device-preview" : undefined}
              aria-keyshortcuts="Control+Shift+M"
              className="relative"
              onClick={() => setPreviewOpen((open) => !open)}
            >
              <MonitorSmartphone aria-hidden="true" />
            </Button>
          </HoverCard>
        </div>
        {onCaptureTodo && (
          <HoverCard content="Save this page title and link to TODO">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Save page to TODO"
              disabled={
                blocked ||
                !showPage ||
                !isWebHref(currentUrl) ||
                loading ||
                locked ||
                Boolean(marks.shot)
              }
              onClick={() =>
                onCaptureTodo({
                  kind: "page",
                  title: state?.title ?? "",
                  url: currentUrl,
                })
              }
            >
              <ListPlus aria-hidden="true" />
            </Button>
          </HoverCard>
        )}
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
        onNewTab={() => void newTab()}
        restoring={!restored}
      />
      {findOpen && canFind && activeTab !== undefined && (
        <BrowserFindBar
          key={`${activeTab}:${state?.navigationId}`}
          tabId={activeTab}
          onClose={() => {
            setFindOpen(false);
            findButton.current?.focus();
          }}
        />
      )}
      {actionsOpen && (
        <BrowserPageActions
          profile={profile}
          url={currentUrl}
          locked={locked}
          onNavigate={(url) => void openAddress(url)}
          onReopen={() => void reopen()}
          onStatus={setMessage}
        />
      )}
      {developmentUrls.length > 0 && (
        <section
          className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border px-3 py-1 text-xs"
          aria-label="Suggested development servers"
        >
          <span className="shrink-0 text-muted-foreground">Dev servers</span>
          {developmentUrls.map((url) => (
            <Button
              key={url}
              size="sm"
              variant="ghost"
              className="max-w-56 shrink-0"
              disabled={!restored || navigating}
              onClick={() => void openAddress(url, true)}
            >
              <ExtendingText>{url}</ExtendingText>
            </Button>
          ))}
        </section>
      )}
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
          key={activeTab}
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
