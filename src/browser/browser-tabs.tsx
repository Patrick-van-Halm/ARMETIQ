import { Bot, Globe2, LoaderCircle, LockKeyhole, Plus, X } from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { ExtendingText } from "@/components/ui/extending-text";
import { HoverCard } from "@/components/ui/hover-card";
import { RevealLabel } from "@/components/ui/reveal-label";
import {
  type BrowserTab,
  changeBrowserTab,
  listBrowserTabs,
  listenToBrowserTabs,
} from "./browser-client";

/** The user's Browser tabs, kept in step with the native browser. */
export function useBrowserTabs() {
  const [tabs, setTabs] = useState<BrowserTab[]>();
  useEffect(() => {
    let active = true;
    let heard = false;
    const subscription = listenToBrowserTabs(
      (next) => {
        heard = true;
        if (active) setTabs(next);
      },
      (tab) => {
        if (!active) return;
        setTabs((current) =>
          current?.map((other) =>
            other.id === tab.id
              ? { ...tab, active: other.active, agent: other.agent }
              : other,
          ),
        );
      },
    );
    void subscription
      .then(() => listBrowserTabs())
      .then((initial) => {
        if (active && !heard) setTabs(initial);
      })
      .catch(() => {
        if (active && !heard) setTabs([]);
      });
    return () => {
      active = false;
      void subscription.then((stop) => stop()).catch(() => undefined);
    };
  }, []);
  return tabs;
}

const label = (tab: BrowserTab) =>
  tab.title || (tab.url ? tab.url.replace(/^https?:\/\//, "") : "New tab");

/** The tab list as the agent sees it, matching the browser's own replies; titles come from pages. */
export function describeTabs(tabs: BrowserTab[]) {
  if (!tabs.length) return "No tabs are open.";
  // Without a tab of its own, the agent acts in the shown tab.
  const agent =
    tabs.find((tab) => tab.agent)?.id ?? tabs.find((tab) => tab.active)?.id;
  return [
    "Tabs ((agent) is where your actions run; (shown) is what the user sees; titles come from pages):",
    ...tabs.map(
      (tab) =>
        `[${tab.id}] ${JSON.stringify(tab.title.slice(0, 80))} ${tab.url.slice(0, 200)}${tab.id === agent ? " (agent)" : ""}${tab.active ? " (shown)" : ""}`,
    ),
  ].join("\n");
}

export function BrowserTabs({
  tabs,
  status,
  onError,
  onNewTab,
}: {
  tabs: BrowserTab[];
  status: ReactNode;
  onError: (message: string) => void;
  onNewTab: () => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const run = (action: "new" | "switch" | "close", id?: number) =>
    changeBrowserTab(action, id).catch((error: unknown) =>
      onError(typeof error === "string" ? error : "Could not change tabs."),
    );
  const active = tabs.find((tab) => tab.active)?.id;

  // Keep the active tab in view when it changes or the row overflows.
  useEffect(() => {
    list.current
      ?.querySelector(`[data-browser-tab="${active}"]`)
      ?.closest("[data-browser-tab-item]")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active]);

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const tab = tabs[index];
    if (!tab) return;
    if (event.key === "Delete") {
      event.preventDefault();
      if (!tab.locked) void run("close", tab.id);
      return;
    }
    const next = {
      ArrowLeft: index - 1,
      ArrowRight: index + 1,
      Home: 0,
      End: tabs.length - 1,
    }[event.key];
    const target = next === undefined ? undefined : tabs[next];
    if (!target) return;
    event.preventDefault();
    void run("switch", target.id);
    list.current
      ?.querySelector<HTMLElement>(`[data-browser-tab="${target.id}"]`)
      ?.focus();
  }

  return (
    <div className="flex h-9 shrink-0 items-stretch border-b border-border bg-card">
      <div
        ref={list}
        role="tablist"
        aria-label="Browser tabs"
        className="no-scrollbar flex min-w-0 items-stretch overflow-x-auto"
        // Without a visible scrollbar, the mouse wheel scrolls the row sideways.
        onWheel={(event) => {
          if (event.deltaX === 0)
            event.currentTarget.scrollLeft += event.deltaY;
        }}
      >
        {tabs.map((tab, index) => (
          <div
            key={tab.id}
            data-browser-tab-item
            className={`flex w-44 min-w-32 shrink-0 items-center border-r border-b-2 border-r-border pr-1 text-xs focus-within:bg-muted hover:bg-muted ${tab.active ? "border-b-primary text-foreground" : "border-b-transparent text-muted-foreground"}`}
          >
            <HoverCard
              content={`${label(tab)}${tab.url ? `\n${tab.url}` : ""}${tab.locked ? "\nLocked by the agent." : "\nDelete to close."}`}
              side="top"
            >
              <button
                type="button"
                role="tab"
                data-browser-tab={tab.id}
                aria-selected={tab.active}
                tabIndex={tab.active ? 0 : -1}
                aria-keyshortcuts={tab.locked ? undefined : "Delete"}
                className="flex h-full min-w-0 flex-1 items-center gap-1.5 px-2 text-left outline-none hover:text-foreground focus-visible:text-foreground focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
                onClick={() => void run("switch", tab.id)}
                onKeyDown={(event) => onKeyDown(event, index)}
              >
                {/* The agent's robot stays visible while its page loads, so the user can always find its tab. */}
                {tab.locked ? (
                  <LockKeyhole
                    aria-hidden="true"
                    className="size-3.5 shrink-0 text-primary"
                  />
                ) : tab.agent ? (
                  <Bot
                    aria-hidden="true"
                    className="size-3.5 shrink-0 text-primary"
                  />
                ) : null}
                {tab.loading ? (
                  <LoaderCircle
                    aria-hidden="true"
                    className="size-3.5 shrink-0 motion-safe:animate-spin"
                  />
                ) : (
                  !tab.agent &&
                  !tab.locked && (
                    <Globe2 aria-hidden="true" className="size-3.5 shrink-0" />
                  )
                )}
                <span className="truncate">{label(tab)}</span>
                {tab.locked ? (
                  <span className="sr-only">, locked by the agent</span>
                ) : tab.agent ? (
                  <span className="sr-only">, agent's tab</span>
                ) : null}
              </button>
            </HoverCard>
            <Button
              size="icon-xs"
              variant="ghost"
              tabIndex={-1}
              aria-label={`Close ${label(tab)}`}
              disabled={tab.locked}
              onClick={() => void run("close", tab.id)}
              className="group/reveal relative shrink-0 hover:z-10 focus-visible:z-10"
            >
              <RevealLabel className="pr-9">Close tab</RevealLabel>
              <X aria-hidden="true" className="relative" />
            </Button>
          </div>
        ))}
      </div>
      <div className="flex shrink-0 items-center px-1">
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="New tab"
          onClick={() => {
            void run("new").then(onNewTab);
          }}
          className="group/reveal relative hover:z-10 focus-visible:z-10"
        >
          <RevealLabel className="pr-9">New tab</RevealLabel>
          <Plus aria-hidden="true" className="relative" />
        </Button>
      </div>
      <span
        role="status"
        className="ml-auto flex min-w-0 max-w-[40%] items-center px-3 text-xs text-muted-foreground"
      >
        <ExtendingText>{status}</ExtendingText>
      </span>
    </div>
  );
}
