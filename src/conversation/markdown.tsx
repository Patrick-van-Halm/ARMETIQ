import { isValidElement, memo, type ReactNode, useMemo, useRef } from "react";
import ReactMarkdown, {
  type Components,
  defaultUrlTransform,
} from "react-markdown";
import remarkGfm from "remark-gfm";
import { HoverCard } from "@/components/ui/hover-card";
import { useToast } from "@/components/ui/toast";
import { isWebHref, openWebLink } from "../browser/web-links";
import { isFileHref, openFileLink } from "../workspace/files/file-links";
import { LocalImage } from "./image-viewer";
import type { MentionContext } from "./mention-editor";
import { maskMentions, remarkUserText } from "./mention-markdown";
import { MentionChip } from "./mention-text";
import { MermaidBlock } from "./mermaid-block";
import { isLocalImage } from "./transcript-images";
import { CopyConversationText } from "./transcript-message";

function CopyableCode({ children }: { children: ReactNode }) {
  const code = useRef<HTMLPreElement>(null);
  const pre = (
    <pre
      ref={code}
      className="overflow-x-auto rounded-md bg-muted/60 p-3 font-mono text-[0.8rem] leading-5 [&>code]:bg-transparent [&>code]:p-0"
    >
      {children}
    </pre>
  );
  if (
    isValidElement<{ className?: string; children?: ReactNode }>(children) &&
    children.props.className?.toLowerCase() === "language-mermaid" &&
    typeof children.props.children === "string"
  ) {
    return <MermaidBlock source={children.props.children}>{pre}</MermaidBlock>;
  }
  return (
    <div className="relative my-2">
      <div className="flex justify-end">
        <CopyConversationText
          text={() => code.current?.textContent ?? ""}
          label="Copy code"
        />
      </div>
      {pre}
    </div>
  );
}

function Link({
  href,
  children,
}: {
  href?: string | undefined;
  children?: ReactNode;
}) {
  const toast = useToast();
  if (isFileHref(href))
    return (
      <HoverCard content={`Open ${href} in Files`}>
        <a
          href={href}
          className="text-primary underline underline-offset-2 hover:text-primary/80"
          onClick={(event) => {
            event.preventDefault();
            const error = openFileLink(href);
            if (error)
              toast.show({
                id: "open-file-link",
                tone: "error",
                message: error,
              });
          }}
        >
          {children}
        </a>
      </HoverCard>
    );
  // The webview must never navigate away, so web links open in the Browser tab after a confirmation.
  if (!isWebHref(href))
    return (
      <HoverCard content={children === href ? undefined : href}>
        <span className="text-primary/80">{children}</span>
      </HoverCard>
    );
  return (
    <HoverCard content={children === href ? undefined : href}>
      <a
        href={href}
        className="text-primary underline underline-offset-2 hover:text-primary/80"
        onClick={(event) => {
          event.preventDefault();
          openWebLink(href);
        }}
      >
        {children}
      </a>
    </HoverCard>
  );
}

const components: Components = {
  a: ({ href, children }) => <Link href={href}>{children}</Link>,
  // Local screenshots show inline. Remote images are blocked by the app's content policy, so show them as links.
  img: ({ src, alt }) =>
    typeof src === "string" && isLocalImage(src) ? (
      <LocalImage src={src} alt={alt ?? ""} />
    ) : (
      <Link href={typeof src === "string" ? src : undefined}>
        {alt || "Image"}
      </Link>
    ),
  h1: ({ children }) => (
    <h3 className="mt-4 mb-2 text-base font-semibold first:mt-0">{children}</h3>
  ),
  h2: ({ children }) => (
    <h4 className="mt-4 mb-2 text-[0.95rem] font-semibold first:mt-0">
      {children}
    </h4>
  ),
  h3: ({ children }) => (
    <h5 className="mt-3 mb-1.5 font-semibold first:mt-0">{children}</h5>
  ),
  h4: ({ children }) => (
    <h6 className="mt-3 mb-1.5 font-semibold first:mt-0">{children}</h6>
  ),
  h5: ({ children }) => (
    <p className="mt-3 mb-1.5 font-semibold first:mt-0">{children}</p>
  ),
  h6: ({ children }) => (
    <p className="mt-3 mb-1.5 font-semibold text-muted-foreground first:mt-0">
      {children}
    </p>
  ),
  p: ({ children }) => <p className="my-2 first:mt-0 last:mb-0">{children}</p>,
  ul: ({ children }) => (
    <ul className="my-2 list-disc space-y-0.5 pl-5 [li>&]:my-0.5">
      {children}
    </ul>
  ),
  ol: ({ children, start }) => (
    <ol
      start={start}
      className="my-2 list-decimal space-y-0.5 pl-5 [li>&]:my-0.5"
    >
      {children}
    </ol>
  ),
  li: ({ children, className }) => (
    <li className={`pl-0.5 [&.task-list-item]:list-none ${className ?? ""}`}>
      {children}
    </li>
  ),
  input: ({ checked }) => (
    <input
      type="checkbox"
      checked={!!checked}
      readOnly
      disabled
      className="mr-1.5 align-middle accent-primary"
    />
  ),
  blockquote: ({ children }) => (
    <blockquote className="my-2 border-l-2 border-border pl-3 text-muted-foreground">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-4 border-border" />,
  pre: ({ children }) => <CopyableCode>{children}</CopyableCode>,
  code: ({ children, className }) => (
    <code
      className={`rounded bg-muted px-1 py-0.5 font-mono text-[0.85em] wrap-anywhere ${className ?? ""}`}
    >
      {children}
    </code>
  ),
  table: ({ children }) => (
    <div className="my-2 overflow-x-auto">
      <table className="w-max min-w-full border-collapse text-left text-[0.8rem]">
        {children}
      </table>
    </div>
  ),
  th: ({ children, style }) => (
    <th
      style={style}
      className="border-b border-border px-2.5 py-1.5 font-semibold"
    >
      {children}
    </th>
  ),
  td: ({ children, style }) => (
    <td style={style} className="border-b border-border/60 px-2.5 py-1.5">
      {children}
    </td>
  ),
};

const plugins = [remarkGfm];

// Keep local file links, which the default transform strips as unsafe.
const urlTransform = (url: string) =>
  isFileHref(url) ? url : defaultUrlTransform(url);

/** Markdown from the agent, or from the user when `mentions` is set: then
 * line breaks are kept and mentions show as chips. Raw HTML is never rendered. */
export const Markdown = memo(function Markdown({
  text,
  className = "text-sm leading-relaxed",
  mentions,
}: {
  text: string;
  className?: string;
  mentions?: MentionContext | undefined;
}) {
  const options = useMemo(() => {
    if (!mentions) return { source: text, plugins, components };
    // Mentions are found before Markdown runs, so they always win over Markdown syntax.
    const { masked, chips } = maskMentions(text, mentions);
    const span: Components["span"] = ({ node, children }) => {
      const index = node?.properties?.dataMention;
      const chip = typeof index === "string" ? chips[Number(index)] : undefined;
      return chip ? (
        <MentionChip chip={chip} context={mentions} />
      ) : (
        <span>{children}</span>
      );
    };
    return {
      source: masked,
      plugins: [...plugins, remarkUserText(chips)],
      components: { ...components, span },
    };
  }, [text, mentions]);
  return (
    <div dir="auto" className={`min-w-0 wrap-anywhere ${className}`}>
      <ReactMarkdown
        remarkPlugins={options.plugins}
        components={options.components}
        urlTransform={urlTransform}
      >
        {options.source}
      </ReactMarkdown>
    </div>
  );
});
