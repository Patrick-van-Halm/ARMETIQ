import { useCallback, useLayoutEffect, useRef, useState } from "react";

const pageSize = 40;

export function useTranscriptHistory(
  sessionId: string | null,
  blockCount: number,
) {
  const scroll = useRef<HTMLElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<string, number>());
  const viewSession = useRef<string | null>(null);
  const lastTop = useRef(0);
  const prepend = useRef<{
    sessionId: string;
    anchor: Element;
    top: number;
    focus: boolean;
  } | null>(null);
  const [starts, setStarts] = useState(new Map<string, number>());
  const recentStart = Math.max(0, blockCount - pageSize);
  const savedStart = sessionId ? starts.get(sessionId) : undefined;
  const firstBlock = Math.min(savedStart ?? recentStart, recentStart);

  // Keep the first visible block stable as new replies arrive.
  if (sessionId && blockCount && savedStart === undefined) {
    setStarts(new Map(starts).set(sessionId, firstBlock));
  }

  function showOlder(focus: boolean) {
    if (!sessionId || !firstBlock || prepend.current) return;
    const anchor = log.current?.firstElementChild;
    if (!anchor) return;
    prepend.current = {
      sessionId,
      anchor,
      top: anchor.getBoundingClientRect().top,
      focus,
    };
    setStarts((previous) =>
      new Map(previous).set(sessionId, Math.max(0, firstBlock - pageSize)),
    );
  }

  function rememberPosition(node: HTMLElement) {
    const top = node.scrollTop;
    const scrollingUp = top < lastTop.current;
    lastTop.current = top;
    if (!sessionId) return;
    if (node.scrollHeight - top - node.clientHeight <= 80)
      positions.current.delete(sessionId);
    else positions.current.set(sessionId, top);
    if (scrollingUp && top <= 96) showOlder(false);
  }

  const observeMessages = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    // Markdown can resize independently of the transcript render.
    const observer = new ResizeObserver(() => {
      const viewport = scroll.current;
      const current = viewSession.current;
      if (viewport && (!current || !positions.current.has(current)))
        viewport.scrollTop = viewport.scrollHeight;
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const node = scroll.current;
    const pending = prepend.current;
    prepend.current = null;
    if (node && pending && pending.sessionId === sessionId) {
      node.scrollTop +=
        pending.anchor.getBoundingClientRect().top - pending.top;
      positions.current.set(pending.sessionId, node.scrollTop);
      // The button moved above the viewport with the newly revealed messages.
      if (pending.focus) node.focus({ preventScroll: true });
    } else if (node) {
      const position = sessionId ? positions.current.get(sessionId) : undefined;
      if (position === undefined || viewSession.current !== sessionId)
        node.scrollTop = position ?? node.scrollHeight;
    }
    if (node) lastTop.current = node.scrollTop;
    viewSession.current = sessionId;
  });

  return {
    scroll,
    log,
    firstBlock,
    showOlder,
    rememberPosition,
    observeMessages,
  };
}
