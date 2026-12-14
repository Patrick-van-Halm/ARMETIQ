import { ArrowDown, ArrowUp, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ExtendingText } from "@/components/ui/extending-text";
import { HoverCard } from "@/components/ui/hover-card";
import { Input } from "@/components/ui/input";
import { findBrowserText, openInSystemBrowser } from "./browser-client";
import {
  bookmarkUrl,
  siteOrigin,
  useBrowserBookmarks,
  useBrowserSitePermissions,
} from "./browser-workspace";
import { isWebHref } from "./web-links";

export function BrowserPageActions({
  profile,
  url,
  locked,
  onNavigate,
  onReopen,
  onStatus,
}: {
  profile: string;
  url: string;
  locked: boolean;
  onNavigate: (url: string) => void;
  onReopen: () => void;
  onStatus: (status: string) => void;
}) {
  const { bookmarks, toggleBookmark } = useBrowserBookmarks(profile);
  const permissions = useBrowserSitePermissions(profile);
  const bookmark = !locked ? bookmarkUrl(url) : undefined;
  const origin = !locked ? siteOrigin(url) : undefined;
  const sites = [
    ...new Set([
      ...(origin ? [origin] : []),
      ...permissions.alwaysAsk,
      ...permissions.navigation,
    ]),
  ];
  const canShare = !locked && isWebHref(url);
  const saved = Boolean(bookmark && bookmarks.includes(bookmark));
  return (
    <div
      id="browser-page-actions"
      className="max-h-56 shrink-0 space-y-3 overflow-auto border-b border-border px-3 py-2"
    >
      <div className="flex flex-wrap gap-1">
        <Button
          size="sm"
          variant="outline"
          disabled={!canShare}
          onClick={() => {
            void navigator.clipboard.writeText(url).then(
              () => onStatus("Page address copied."),
              () => onStatus("Could not copy the page address."),
            );
          }}
        >
          Copy URL
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!canShare}
          onClick={() => {
            void openInSystemBrowser(url).catch(() =>
              onStatus("Could not open the system browser."),
            );
          }}
        >
          Open in system browser
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!bookmark}
          onClick={() => {
            if (bookmark) toggleBookmark(bookmark);
          }}
        >
          {saved ? "Remove bookmark" : "Bookmark page"}
        </Button>
        <HoverCard content="Shortcut: Ctrl+Shift+T">
          <Button
            size="sm"
            variant="ghost"
            aria-keyshortcuts="Control+Shift+T"
            onClick={onReopen}
          >
            Reopen closed tab
          </Button>
        </HoverCard>
      </div>
      <section aria-label="Workspace bookmarks" className="space-y-1">
        <h3 className="text-xs font-medium">Workspace bookmarks</h3>
        {!bookmarks.length && (
          <p className="text-xs text-muted-foreground">No bookmarks yet.</p>
        )}
        <ul className="divide-y divide-border">
          {bookmarks.map((value) => (
            <li key={value} className="flex items-center gap-1">
              <Button
                size="sm"
                variant="ghost"
                className="min-w-0 justify-start"
                disabled={locked}
                onClick={() => onNavigate(value)}
              >
                <ExtendingText>{value}</ExtendingText>
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                className="ml-auto shrink-0"
                aria-label={`Remove bookmark ${value}`}
                onClick={() => toggleBookmark(value)}
              >
                <X aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      </section>
      <section aria-label="Site permissions" className="space-y-1">
        <h3 className="text-xs font-medium">Site permissions for the agent</h3>
        <p className="text-xs text-muted-foreground">
          Session approval only allows opening an address on this site. It
          doesn’t allow reading pages, interacting, sharing diagnostics, or
          signing in.
        </p>
        {!sites.length && (
          <p className="text-xs text-muted-foreground">
            Open a page to manage its permissions.
          </p>
        )}
        <ul className="divide-y divide-border">
          {sites.map((site) => (
            <li
              key={site}
              className="flex flex-wrap items-center justify-between gap-1 py-1 text-xs"
            >
              <span className="min-w-0 break-all">{site}</span>
              <div className="flex items-center gap-1">
                {permissions.navigation.includes(site) && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => permissions.setSite(site, "default")}
                  >
                    Revoke session approval
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  aria-pressed={permissions.alwaysAsk.includes(site)}
                  onClick={() =>
                    permissions.setSite(
                      site,
                      permissions.alwaysAsk.includes(site) ? "default" : "ask",
                    )
                  }
                >
                  {permissions.alwaysAsk.includes(site)
                    ? "Use global setting"
                    : "Always ask"}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

export function BrowserFindBar({
  tabId,
  onClose,
}: {
  tabId: number;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<{
    query: string;
    label: string;
    count?: number;
  }>();
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    inputRef.current?.focus();
  }, []);
  const ready = result?.query === query && (result.count ?? 0) > 0;
  useEffect(() => {
    let active = true;
    function report(label: string, count?: number) {
      if (active)
        setResult(
          count === undefined ? { query, label } : { query, label, count },
        );
    }
    const timer = window.setTimeout(() => {
      void findBrowserText(tabId, query ? "start" : "stop", query).then(
        (count) =>
          report(
            count === 0
              ? "No matches"
              : count === null
                ? ""
                : `${count} ${count === 1 ? "match" : "matches"}`,
            count ?? undefined,
          ),
        (error: unknown) =>
          report(typeof error === "string" ? error : "Could not find text."),
      );
    }, 140);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [tabId, query]);
  useEffect(
    () => () => {
      void findBrowserText(tabId, "stop").catch(() => undefined);
    },
    [tabId],
  );

  function step(direction: "previous" | "next") {
    if (!ready) return;
    void findBrowserText(tabId, direction).catch((error: unknown) => {
      setResult({
        query,
        label: typeof error === "string" ? error : "Could not find text.",
      });
    });
  }
  return (
    <search
      className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border px-3 py-2"
      aria-label="Find in page"
    >
      <Input
        ref={inputRef}
        aria-label="Find text in page"
        className="min-w-32 basis-36 flex-1"
        value={query}
        maxLength={256}
        placeholder="Find in page"
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onClose();
          } else if (event.key === "Enter") {
            event.preventDefault();
            step(event.shiftKey ? "previous" : "next");
          }
        }}
      />
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="Previous match"
        disabled={!ready}
        onClick={() => step("previous")}
      >
        <ArrowUp aria-hidden="true" />
      </Button>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="Next match"
        disabled={!ready}
        onClick={() => step("next")}
      >
        <ArrowDown aria-hidden="true" />
      </Button>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="Close find"
        onClick={onClose}
      >
        <X aria-hidden="true" />
      </Button>
      <span role="status" className="text-xs text-muted-foreground">
        {result?.query === query ? result.label : ""}
      </span>
    </search>
  );
}
