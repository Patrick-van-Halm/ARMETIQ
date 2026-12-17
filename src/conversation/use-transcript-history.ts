import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  readConversationSetting,
  writeConversationSetting,
} from "./conversation-storage";

const pageSize = 40;
type Position = { id: string; offset: number; activity?: string };
type ReadingView = {
  first: number;
  following: boolean;
  initial: Position | null;
  seen: string | undefined;
};

function storedPosition(key: string): Position | null {
  const value = readConversationSetting(key);
  return value &&
    typeof value === "object" &&
    "id" in value &&
    "offset" in value &&
    typeof value.id === "string" &&
    typeof value.offset === "number" &&
    Number.isFinite(value.offset)
    ? {
        id: value.id,
        offset: value.offset,
        ...("activity" in value && typeof value.activity === "string"
          ? { activity: value.activity }
          : {}),
      }
    : null;
}

function atBottom(node: HTMLElement) {
  return node.scrollHeight - node.clientHeight - node.scrollTop <= 2;
}

function visibleAnchor(
  viewport: HTMLElement,
  log: HTMLElement,
): Position | null {
  const top = viewport.getBoundingClientRect().top;
  const header = viewport.querySelector("[data-transcript-controls]");
  const visibleTop = Math.max(
    top,
    header?.getBoundingClientRect().bottom ?? top,
  );
  for (const child of log.children) {
    if (!(child instanceof HTMLElement) || !child.dataset.message) continue;
    const rect = child.getBoundingClientRect();
    if (rect.bottom <= visibleTop) continue;
    for (const [index, segment] of child
      .querySelectorAll<HTMLElement>("[data-activity]")
      .entries()) {
      const area = segment.getBoundingClientRect();
      if (
        area.top <= visibleTop &&
        area.bottom > visibleTop &&
        segment.dataset.activity
      )
        return {
          id: child.dataset.message,
          activity: String(index),
          offset: area.top - top,
        };
    }
    return { id: child.dataset.message, offset: rect.top - top };
  }
  return null;
}

export function useTranscriptHistory(
  sessionId: string | null,
  durable: boolean,
  ids: readonly string[],
  replyIds: readonly string[],
) {
  const scroll = useRef<HTMLElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const viewSession = useRef<string | null>(null);
  const position = useRef<Position | null>(null);
  const seen = useRef<string | undefined>(undefined);
  const lastTop = useRef(0);
  const saveTimer = useRef<number>(undefined);
  const queuedSave = useRef<{
    key: string;
    anchor: Position | null;
    seen: string | null;
  }>(undefined);
  const saved = useRef(
    new Map<string, { anchor: Position | null; seen?: string | undefined }>(),
  );
  const pending = useRef<{
    sessionId: string;
    id: string;
    focus: boolean;
    message: boolean;
  } | null>(null);
  const [views, setViews] = useState(new Map<string, ReadingView>());
  const recent = Math.max(0, ids.length - pageSize);
  const key = sessionId ? `reading:${sessionId}` : "";
  const view = sessionId ? views.get(sessionId) : undefined;
  const initial = view ? view.initial : durable ? storedPosition(key) : null;
  const initialIndex = initial ? ids.indexOf(initial.id) : -1;
  const firstBlock = Math.min(
    view?.first ?? (initialIndex < 0 ? recent : initialIndex),
    recent,
  );
  const following =
    view?.following ?? (!initial || (ids.length > 0 && initialIndex < 0));
  const storedSeen =
    !view && durable ? readConversationSetting(`${key}:seen`) : undefined;
  const readThrough = view
    ? view.seen
    : typeof storedSeen === "string"
      ? storedSeen
      : undefined;

  // Initialize the history window when its blocks are available, not in an effect.
  if (sessionId && ids.length && !view)
    setViews(
      new Map(views).set(sessionId, {
        initial,
        first: firstBlock,
        following,
        seen: readThrough,
      }),
    );

  function updateView(first: number, follow: boolean) {
    if (!sessionId) return;
    const lastSeen = seen.current;
    setViews((previous) =>
      new Map(previous).set(sessionId, {
        initial,
        first,
        following: follow,
        seen: lastSeen,
      }),
    );
  }

  const flushReading = useCallback(() => {
    window.clearTimeout(saveTimer.current);
    const queued = queuedSave.current;
    queuedSave.current = undefined;
    if (queued) {
      writeConversationSetting(queued.key, queued.anchor);
      writeConversationSetting(`${queued.key}:seen`, queued.seen);
    }
  }, []);

  useEffect(() => {
    window.addEventListener("pagehide", flushReading);
    return () => {
      window.removeEventListener("pagehide", flushReading);
      flushReading();
    };
  }, [flushReading]);

  function persist(anchor: Position | null, scrolling = false) {
    if (!sessionId) return;
    saved.current.set(sessionId, { anchor, seen: seen.current });
    if (!durable) return;
    if (queuedSave.current && queuedSave.current.key !== key) flushReading();
    queuedSave.current = { key, anchor, seen: seen.current ?? null };
    if (scrolling) {
      // The desktop backend rewrites preferences as a file, not browser memory.
      window.clearTimeout(saveTimer.current);
      saveTimer.current = window.setTimeout(flushReading, 120);
    } else {
      flushReading();
    }
  }

  const restore = useCallback(() => {
    const node = scroll.current;
    if (!node) return;
    const anchor = position.current;
    if (!anchor) {
      node.scrollTop = node.scrollHeight;
    } else {
      const message = log.current?.querySelector(
        `[data-message="${CSS.escape(anchor.id)}"]`,
      );
      const target = anchor.activity
        ? (message?.querySelectorAll("[data-activity]")[
            Number(anchor.activity)
          ] ?? message)
        : message;
      if (target)
        node.scrollTop +=
          target.getBoundingClientRect().top -
          node.getBoundingClientRect().top -
          anchor.offset;
    }
    lastTop.current = node.scrollTop;
  }, []);

  const [messages, observeMessages] = useState<HTMLDivElement | null>(null);
  const onResize = useEffectEvent(() => {
    const node = scroll.current;
    if (!node || !log.current || viewSession.current !== sessionId) return;
    restore();
    // A taller viewport or collapsed output can clamp a reading anchor to the end.
    if (position.current && atBottom(node)) jumpLatest();
  });

  useLayoutEffect(() => {
    if (!messages || !scroll.current) return;
    const observer = new ResizeObserver(onResize);
    observer.observe(messages);
    observer.observe(scroll.current);
    return () => observer.disconnect();
  }, [messages]);

  function reveal(index: number, id: string, message = false, focus = true) {
    if (!sessionId) return;
    pending.current = { sessionId, id, focus, message };
    updateView(Math.min(firstBlock, index), false);
  }

  function showOlder(focus: boolean) {
    if (!sessionId || !firstBlock) return;
    const node = scroll.current;
    if (!node || !log.current) return;
    position.current ??= visibleAnchor(node, log.current);
    if (focus) node.focus({ preventScroll: true });
    updateView(Math.max(0, firstBlock - pageSize), false);
  }

  function jumpLatest() {
    if (!sessionId) return;
    position.current = null;
    seen.current = replyIds.at(-1);
    updateView(firstBlock, true);
    persist(null);
    restore();
  }

  function rememberPosition(node: HTMLElement) {
    if (!sessionId || viewSession.current !== sessionId || !log.current) return;
    const top = node.scrollTop;
    const up = top < lastTop.current - 1;
    if (top === lastTop.current) return;
    lastTop.current = top;
    const nearEnd = atBottom(node);
    const anchor = nearEnd ? null : visibleAnchor(node, log.current);
    position.current = anchor;
    if (nearEnd) seen.current = replyIds.at(-1);
    persist(anchor, true);
    if (up && top <= 96 && firstBlock) showOlder(false);
    else if (following !== nearEnd) updateView(firstBlock, nearEnd);
  }

  useLayoutEffect(() => {
    const node = scroll.current;
    if (!node || (sessionId && !ids.length && initial)) return;
    if (viewSession.current !== sessionId) {
      viewSession.current = sessionId;
      const snapshot = sessionId ? saved.current.get(sessionId) : undefined;
      position.current = snapshot
        ? snapshot.anchor
        : initialIndex < 0
          ? null
          : initial;
      seen.current = snapshot ? snapshot.seen : readThrough;
      if (following) seen.current ??= replyIds.at(-1);
    }
    const target = pending.current;
    pending.current = null;
    if (target && target.sessionId === sessionId) {
      const attr = target.message ? "data-message" : "data-activity";
      const item = log.current?.querySelector<HTMLElement>(
        `[${attr}="${CSS.escape(target.id)}"]`,
      );
      if (item) {
        const controls = node.querySelector("[data-transcript-controls]");
        node.scrollTop +=
          item.getBoundingClientRect().top -
          node.getBoundingClientRect().top -
          (controls?.getBoundingClientRect().height ?? 0) -
          8;
        if (target.focus) {
          item.tabIndex = -1;
          item.focus({ preventScroll: true });
        }
        if (log.current) position.current = visibleAnchor(node, log.current);
        lastTop.current = node.scrollTop;
        persist(position.current);
        return;
      }
    }
    if (following && seen.current !== replyIds.at(-1)) {
      seen.current = replyIds.at(-1);
      persist(null);
    }
    restore();
  });

  const seenIndex = readThrough ? replyIds.indexOf(readThrough) : -1;
  const unread = following ? [] : replyIds.slice(seenIndex + 1);
  return {
    scroll,
    log,
    observeMessages,
    firstBlock,
    reveal,
    showOlder,
    rememberPosition,
    jumpLatest,
    following,
    unread,
    currentAnchor: () => position.current?.id,
  };
}
