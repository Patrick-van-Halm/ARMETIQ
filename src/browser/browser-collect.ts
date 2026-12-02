import {
  getBrowserSearchResults,
  getBrowserStatus,
  navigateBrowser,
} from "./browser-client";

export async function collectBrowserPage(
  input: string,
  count: number | undefined,
  onShow: () => void,
  signal: AbortSignal,
) {
  const before = await getBrowserStatus();
  signal.throwIfAborted();
  const expected = await navigateBrowser(input, count !== undefined);
  signal.throwIfAborted();
  onShow();
  const deadline = Date.now() + 15_000;
  let navigationId: number | undefined;
  do {
    signal.throwIfAborted();
    const state = await getBrowserStatus();
    if (navigationId !== undefined && state.navigationId !== navigationId) {
      throw new Error("The browser moved to a different page.");
    }
    if (
      state.navigationId !== null &&
      state.navigationId !== before.navigationId &&
      state.requestedUrl === expected
    ) {
      navigationId = state.navigationId;
      if (state.error) throw new Error(state.error);
      if (!state.loading) {
        if (count !== undefined) {
          const results = await getBrowserSearchResults(navigationId);
          if (results.length) return { results: results.slice(0, count) };
        } else {
          const { readBrowserMarkdown } = await import("./browser-markdown");
          signal.throwIfAborted();
          const { url, title, markdown, truncated } =
            await readBrowserMarkdown(navigationId);
          const limit = 40_000;
          if (!markdown.trim())
            throw new Error("The browser found no readable page content.");
          return {
            page: {
              url,
              title,
              markdown: markdown.slice(0, limit),
              truncated: truncated || markdown.length > limit,
            },
          };
        }
      }
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 200));
  } while (Date.now() < deadline);
  throw new Error(
    count === undefined
      ? "The browser did not finish loading in time."
      : "DuckDuckGo did not return readable search results.",
  );
}
