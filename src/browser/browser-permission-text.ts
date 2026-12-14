import type { BrowserDiagnostic, BrowserInteraction } from "./browser-client";
import type { BrowserRequest, Interaction } from "./browser-request";

export const signInPrefix = "Sign-in needs your approval: ";
export const noPreviewPage =
  "Open a page in your own Browser tab before changing its device preview.";

const diagnosticConsent = {
  console:
    "Allow the agent to read this tab’s console messages and script errors? Logs may contain sensitive data.",
  network:
    "Allow the agent to see a limited list of requests that received HTTP responses or failed? Credentials, URL queries, headers, and bodies are not shared.",
  memory:
    "Allow the agent to see how much JavaScript heap memory this tab uses? No heap contents are shared.",
  sources:
    "Allow the agent to see which scripts and stylesheets this tab loaded? Their contents are not shared.",
  performance:
    "Allow the agent to see a snapshot of this tab’s performance metrics? No recording is taken.",
} satisfies Record<BrowserDiagnostic, string>;

export function describeInteraction(
  action: BrowserInteraction["action"],
  { target, index, x, y, text, pages }: Interaction,
) {
  const place =
    index !== undefined
      ? ` element [${index}]`
      : target
        ? ` “${target}”`
        : x !== undefined
          ? ` the point (${x}, ${y}) from the screenshot`
          : "";
  if (action === "click") return `Click${place}`;
  if (action === "type") return `Type “${text}”${place ? ` into${place}` : ""}`;
  if (action === "select") return `Choose “${text}” in${place}`;
  if (action === "show") return `Show you${place || " the tab"}`;
  if (action === "scroll") {
    const amount = pages ?? 1;
    return `Scroll ${amount < 0 ? "up" : "down"} ${Math.abs(amount)} page(s)${place ? ` over${place}` : ""}`;
  }
  return `Press ${text}${place ? ` in${place}` : ""}`;
}

export function describeRequest(action: BrowserRequest["action"]) {
  return {
    read: "Allow the agent to read and receive the text of this page?",
    ...diagnosticConsent,
    emulate:
      "Allow the agent to change this tab’s device preview? The page reloads if the user agent changes.",
    screenshot:
      "Allow the agent to take and receive a screenshot of this page?",
    search: "Allow the agent to search DuckDuckGo in the Browser tab?",
    open: "Allow the agent to open this address in the current tab?",
    new_tab: "Allow the agent to open this address in a new tab?",
    tabs: "Allow the agent to see the titles and addresses of your open tabs?",
    switch_tab: "Allow the agent to switch to this tab?",
    close_tab: "Allow the agent to close this tab?",
    click: "Allow the agent to click on this page?",
    type: "Allow the agent to type on this page?",
    press: "Allow the agent to press a key on this page?",
    scroll: "Allow the agent to scroll this page?",
    select: "Allow the agent to choose an option on this page?",
    show: "The agent wants to show you this tab.",
    lock: "The agent tried to lock its Browser tab.",
    release: "The agent tried to release its Browser tab.",
  }[action];
}
