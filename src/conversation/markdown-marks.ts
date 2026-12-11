/** Live Markdown styling for the composer. The syntax stays in the text, dimmed, so the draft is still plain Markdown. */

const MARK = "text-muted-foreground";
const CODE = "bg-muted font-mono text-[0.85em]";
const INLINE: [RegExp, string][] = [
  [/(?<![\w\\])(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, "font-semibold"],
  [/(?<![*\\])(\*)(?![\s*])(.+?)(?<![\s*\\])\*(?!\*)/g, "italic"],
  [/(?<![\w\\])(_)(?![\s_])(.+?)(?<![\s_])_(?!\w)/g, "italic"],
  [/(~~)(?=\S)(.+?)(?<=\S)~~/g, "line-through"],
];
/** Longer drafts, such as big pastes, stay unstyled to keep typing fast. */
const MAX_STYLED = 20_000;

/** The Tailwind classes for each UTF-16 index of `text`. */
export function markdownClasses(text: string): string[] {
  const marks: string[][] = Array.from({ length: text.length }, () => []);
  if (text.length > MAX_STYLED) return marks.map(() => "");
  const add = (start: number, end: number, className: string) => {
    for (let index = start; index < end; index++) marks[index]?.push(className);
  };
  let fence: string | null = null;
  let at = 0;
  for (const line of text.split("\n")) {
    const end = at + line.length;
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]?.[0];
    if (fence || marker) {
      if (marker && (!fence || marker === fence)) {
        add(at, end, MARK);
        fence = fence ? null : marker;
      }
      add(at, end, "font-mono text-[0.85em]");
    } else {
      const heading = /^#{1,6}(?= )/.exec(line);
      if (heading) {
        add(at, end, "font-semibold");
        add(at, at + heading[0].length, MARK);
      }
      if (/^ {0,3}>/.test(line)) add(at, end, MARK);
      const list = /^\s*(?:[-*+]|\d+[.)])(?= )/.exec(line);
      if (list) add(at, at + list[0].length, "text-primary");
      inline(line, at, add);
    }
    at = end + 1;
  }
  return marks.map((list) => [...new Set(list)].join(" "));
}

function inline(
  line: string,
  at: number,
  add: (start: number, end: number, className: string) => void,
) {
  const code: [number, number][] = [];
  // A file mention still being typed isn't a chip yet; keep Markdown out of its path.
  for (const match of line.matchAll(
    /(?<![^\s*_~])@(?:"(?:[^"\\]|\\.)*"?|\S+)/g,
  ))
    code.push([at + match.index, at + match.index + match[0].length]);
  for (const match of line.matchAll(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g)) {
    const start = at + match.index;
    const end = start + match[0].length;
    const ticks = match[1]?.length ?? 1;
    code.push([start, end]);
    add(start, end, CODE);
    add(start, start + ticks, MARK);
    add(end - ticks, end, MARK);
  }
  const free = (start: number, end: number) =>
    code.every(([from, to]) => end <= from || start >= to);
  for (const [pattern, className] of INLINE)
    for (const match of line.matchAll(pattern)) {
      const start = at + match.index;
      const end = start + match[0].length;
      if (!free(start, end)) continue;
      const marker = match[1]?.length ?? 1;
      add(start, end, className);
      add(start, start + marker, MARK);
      add(end - marker, end, MARK);
    }
  for (const match of line.matchAll(/\[([^\]\n]+)\]\(([^)\s]+)\)/g)) {
    const start = at + match.index;
    const end = start + match[0].length;
    if (!free(start, end)) continue;
    const textEnd = start + 1 + (match[1]?.length ?? 0);
    add(start, start + 1, MARK);
    add(start + 1, textEnd, "text-primary");
    add(textEnd, end, MARK);
  }
}
