import { type Chip, type MentionContext, segmentsOf } from "./mention-editor";

type MdNode = {
  type: string;
  value?: string;
  url?: string;
  alt?: string;
  title?: string | null;
  children?: MdNode[];
  data?: object;
};

/** Each mention becomes one private-use character before Markdown parses the
 * text, so Markdown syntax inside a path (`__init__`, `*`, `www.`) can't split it. */
const BASE = 0xe000;
const MASKED = /([-])/;

export function maskMentions(text: string, context: MentionContext) {
  const chips: Chip[] = [];
  const masked = segmentsOf(text, context, true)
    .map((segment) =>
      typeof segment === "string"
        ? segment
        : String.fromCharCode(BASE + chips.push(segment) - 1),
    )
    .join("");
  return { masked, chips };
}

/** Remark plugin for masked sent prompts: keeps the user's line breaks, and
 * turns mentions into `span[data-mention]` placeholders for the chip renderer.
 * Code and links get the raw mention text back. */
export function remarkUserText(chips: Chip[]) {
  const chipAt = (char: string) => chips[char.charCodeAt(0) - BASE];
  const unmask = (value: string) =>
    value
      .split(MASKED)
      .map((part, index) => (index % 2 ? (chipAt(part)?.token ?? part) : part))
      .join("");
  const lines = (value: string): MdNode[] =>
    value
      .split("\n")
      .flatMap((line, index) => [
        ...(index ? [{ type: "break" }] : []),
        ...(line ? [{ type: "text", value: line }] : []),
      ]);
  const split = (value: string): MdNode[] =>
    value.split(MASKED).flatMap((part, index): MdNode[] => {
      if (!(index % 2)) return lines(part);
      const chip = chipAt(part);
      if (!chip) return lines(part);
      return [
        {
          type: "emphasis",
          children: [],
          data: {
            hName: "span",
            hProperties: { dataMention: String(chips.indexOf(chip)) },
          },
        },
      ];
    });
  const visit = (node: MdNode, chipsAllowed: boolean) => {
    if (node.url) node.url = unmask(node.url);
    if (node.alt) node.alt = unmask(node.alt);
    if (node.title) node.title = unmask(node.title);
    if (node.value && node.type !== "text") node.value = unmask(node.value);
    if (!node.children) return;
    // A chip inside a link would nest one control in another.
    const allowed =
      chipsAllowed && node.type !== "link" && node.type !== "linkReference";
    node.children = node.children.flatMap((child) => {
      if (child.type === "text" && child.value)
        return allowed
          ? split(child.value)
          : [{ ...child, value: unmask(child.value) }];
      visit(child, allowed);
      return [child];
    });
  };
  return () => (tree: MdNode) => visit(tree, true);
}
