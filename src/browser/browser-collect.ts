import {
  getBrowserSearchResults,
  getBrowserStatus,
  navigateBrowser,
} from "./browser-client";

export async function collectBrowserPage(
  input: string,
  count: number | undefined,
  isActive: () => boolean,
  profile: string,
) {
  const assertActive = () => {
    if (!isActive()) throw new Error("Research was cancelled.");
  };
  const before = await getBrowserStatus(true);
  assertActive();
  const expected = await navigateBrowser(
    input,
    count !== undefined,
    true,
    false,
    profile,
  );
  const deadline = Date.now() + 15_000;
  let navigationId: number | undefined;
  do {
    assertActive();
    const state = await getBrowserStatus(true);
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
          const fragments = await getBrowserSearchResults(navigationId);
          if (fragments.length) {
            const { browserSearchText } = await import("./browser-text");
            const results = browserSearchText(fragments);
            if (results.length) return { results: results.slice(0, count) };
          }
        } else {
          const { readBrowserText } = await import("./browser-text");
          assertActive();
          const { url, title, text, truncated } = await readBrowserText(
            navigationId,
            true,
          );
          const limit = 40_000;
          if (!text.trim())
            throw new Error("The browser found no readable page content.");
          return {
            page: {
              url,
              title,
              text: text.slice(0, limit),
              truncated: truncated || text.length > limit,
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
