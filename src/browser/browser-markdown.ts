import TurndownService from "turndown";
import { getBrowserPage } from "./browser-client";

class TextSafeTurndown extends TurndownService {
  override escape(value: string) {
    // Entity-encoded page text must not turn back into Markdown HTML.
    return super.escape(value).replace(/&/g, "&amp;").replace(/</g, "&lt;");
  }
}

function webLink(value: string, base: string) {
  try {
    const url = new URL(value, base);
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.href
      : null;
  } catch {
    return null;
  }
}

export async function readBrowserMarkdown(
  navigationId?: number,
  research = false,
) {
  const { url, title, html, truncated } = await getBrowserPage(
    navigationId,
    research,
  );
  // Template content is inert, including resource loads, and never enters the document.
  const template = document.createElement("template");
  template.innerHTML = html;

  const content = template.content;
  for (const element of content.querySelectorAll(
    "head, title, base, script, style, noscript, template, iframe, frame, object, embed, svg, math, audio, video, link, meta",
  )) {
    element.remove();
  }
  for (const anchor of content.querySelectorAll("a[href]")) {
    const href = anchor.getAttribute("href")?.trim();
    const safe = href ? webLink(href, url) : null;
    if (safe) anchor.setAttribute("href", safe);
    else anchor.removeAttribute("href");
  }
  // Keep image descriptions without creating new remote requests in Markdown readers.
  for (const image of content.querySelectorAll("img")) {
    image.replaceWith(image.getAttribute("alt") ?? "");
  }

  const markdown = new TextSafeTurndown({ headingStyle: "atx" }).turndown(
    content,
  );
  return { url, title, markdown, truncated };
}
