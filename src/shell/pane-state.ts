export const browserPaneKey = (profile: string) => `browser-open:${profile}`;

export function readPanes(
  checkout: string | undefined,
  profile: string,
  read: (key: string) => string | undefined,
) {
  const saved = checkout ? read(`panes:${checkout}`)?.split(",") : undefined;
  // A legacy checkout-wide "browser" flag cannot identify the chat that opened it.
  const browser = Boolean(profile) && read(browserPaneKey(profile)) === "true";
  return {
    browser,
    console: saved?.includes("console") ?? false,
    files: !browser && Boolean(saved?.includes("files")),
    graph: !browser && Boolean(saved?.includes("graph")),
    todos: saved?.includes("todos"),
  };
}
