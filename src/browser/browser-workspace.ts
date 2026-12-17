import { useEffect, useSyncExternalStore } from "react";
import { desktopPreferences } from "../settings/desktop-preferences";
import { browserWorkspace } from "./browser-profile";
import { isWebHref } from "./web-links";

const changed = new Event("armetiq:browser-workspace-changed");
const empty: readonly string[] = [];
const suggestions = new Map<string, readonly string[]>();
const queuedOpens = new Map<string, string>();
const sessionNavigation = new Map<string, readonly string[]>();
const storedLists = new Map<string, readonly string[]>();

function subscribe(callback: () => void) {
  window.addEventListener(changed.type, callback);
  return () => window.removeEventListener(changed.type, callback);
}

function publish() {
  window.dispatchEvent(changed);
}

function loopback(value: unknown) {
  if (typeof value !== "string" || !isWebHref(value)) return null;
  const url = new URL(value);
  const host = url.hostname;
  return host === "localhost" ||
    host === "[::1]" ||
    (host.startsWith("127.") && /^127(?:\.\d+){3}$/.test(host))
    ? url.href
    : null;
}

/** Listen even when the Browser pane is closed. Suggestions never navigate on their own. */
export function useBrowserDevUrls(profile: string) {
  useEffect(() => {
    function receive(event: Event) {
      if (!(event instanceof CustomEvent)) return;
      const url = loopback(event.detail);
      if (!url) return;
      const list = suggestions.get(profile) ?? empty;
      suggestions.set(
        profile,
        [url, ...list.filter((value) => value !== url)].slice(0, 5),
      );
      if (event.type === "armetiq:open-dev-url") queuedOpens.set(profile, url);
      publish();
    }
    window.addEventListener("armetiq:dev-url", receive);
    window.addEventListener("armetiq:open-dev-url", receive);
    return () => {
      window.removeEventListener("armetiq:dev-url", receive);
      window.removeEventListener("armetiq:open-dev-url", receive);
    };
  }, [profile]);
}

export function useDevSuggestions(profile: string) {
  const urls = useSyncExternalStore(
    subscribe,
    () => suggestions.get(profile) ?? empty,
  );
  const queued = useSyncExternalStore(subscribe, () =>
    queuedOpens.get(profile),
  );
  return { urls, queued };
}

export function takeDevUrl(profile: string) {
  const url = queuedOpens.get(profile);
  if (queuedOpens.delete(profile)) publish();
  return url;
}

function storedList(key: string) {
  const cached = storedLists.get(key);
  if (cached) return cached;
  let value: unknown;
  try {
    value = JSON.parse(desktopPreferences.read(key) ?? "[]");
  } catch {
    value = [];
  }
  const list = Array.isArray(value)
    ? value.filter(
        (item): item is string => typeof item === "string" && isWebHref(item),
      )
    : empty;
  storedLists.set(key, list);
  return list;
}

function toggleStored(key: string, value: string) {
  const list = storedList(key);
  const next = list.includes(value)
    ? list.filter((item) => item !== value)
    : [value, ...list].slice(0, 25);
  storedLists.set(key, next);
  desktopPreferences.write(key, JSON.stringify(next));
  publish();
}

/** Retain bookmark paths, but don't write query parameters or fragments that may contain tokens. */
export function bookmarkUrl(value: string) {
  if (!isWebHref(value)) return undefined;
  const url = new URL(value);
  return url.origin + url.pathname;
}

export function useBrowserBookmarks(profile: string) {
  const key = `armetiq:browser-bookmarks:${browserWorkspace(profile)}`;
  const bookmarks = useSyncExternalStore(subscribe, () => storedList(key));
  return { bookmarks, toggleBookmark: (url: string) => toggleStored(key, url) };
}

const permissionKey = (profile: string) =>
  `armetiq:browser-ask-site:${browserWorkspace(profile)}`;

export function siteOrigin(value: string | undefined) {
  return isWebHref(value) ? new URL(value).origin : undefined;
}

export function useBrowserSitePermissions(profile: string) {
  const alwaysAsk = useSyncExternalStore(subscribe, () =>
    storedList(permissionKey(profile)),
  );
  const navigation = useSyncExternalStore(
    subscribe,
    () => sessionNavigation.get(profile) ?? empty,
  );
  function setSite(origin: string, setting: "default" | "ask" | "session") {
    if (alwaysAsk.includes(origin) !== (setting === "ask"))
      toggleStored(permissionKey(profile), origin);
    sessionNavigation.set(profile, [
      ...(setting === "session" ? [origin] : []),
      ...navigation.filter((site) => site !== origin),
    ]);
    publish();
  }
  return { alwaysAsk, navigation, setSite };
}
