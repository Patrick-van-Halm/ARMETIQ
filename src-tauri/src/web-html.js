import { compile } from "html-to-text";

const title = compile({
  baseElements: { selectors: ["title"], returnDomByDefault: false },
  wordwrap: false,
});

function publicLink(href, base) {
  if (!href || href.startsWith("#")) return null;
  try {
    const url = new URL(href, base);
    return (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

const skip = ["footer", "head", "iframe", "nav", "noscript", "script", "style", "svg", "template", "img"].map((selector) => ({ selector, format: "skip" }));

const options = {
  wordwrap: false,
  selectors: [
    ...skip,
    ...["h1", "h2", "h3", "h4", "h5", "h6"].map((selector) => ({ selector, options: { uppercase: false } })),
    { selector: "a", format: "sourceLink" },
  ],
  formatters: {
    sourceLink(element, walk, builder) {
      const url = publicLink(element.attribs.href, builder.metadata.base);
      if (url) builder.addInline("[");
      walk(element.children, builder);
      if (url) builder.addInline(`](${url})`);
    },
  },
};

const mainText = compile({
  ...options,
  baseElements: { selectors: ["main", "article"], orderBy: "occurrence", returnDomByDefault: false },
});
const bodyText = compile(options);
const fragmentText = compile({
  wordwrap: false,
  selectors: [...skip, { selector: "a", format: "inline" }],
});

export function htmlToInlineText(html) {
  return fragmentText(html).replace(/\s+/g, " ").trim();
}

export function htmlToText(html, base) {
  const metadata = { base };
  return { title: title(html), text: mainText(html, metadata) || bodyText(html, metadata) };
}
