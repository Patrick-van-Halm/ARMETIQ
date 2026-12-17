import { htmlToInlineText, htmlToText } from "../../src-tauri/src/web-html.js";
import { getBrowserPage, type getBrowserSearchResults } from "./browser-client";

export function browserSearchText(
  fragments: Awaited<ReturnType<typeof getBrowserSearchResults>>,
) {
  return fragments
    .map(({ titleHtml, url, snippetHtml }) => ({
      title: htmlToInlineText(titleHtml).slice(0, 256),
      url,
      snippet: htmlToInlineText(snippetHtml).slice(0, 512),
    }))
    .filter(({ title }) => title);
}

export async function readBrowserText(
  navigationId?: number,
  research = false,
  profile?: string,
) {
  const { url, title, html, truncated } = await getBrowserPage(
    navigationId,
    research,
    profile,
  );
  return { url, title, truncated, text: htmlToText(html, url).text };
}
