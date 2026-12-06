import { memo, type ReactNode } from "react";
import ReactMarkdown, {
  type Components,
  defaultUrlTransform,
} from "react-markdown";
import remarkGfm from "remark-gfm";
import { useToast } from "@/components/ui/toast";
import { isWebHref, openWebLink } from "../browser/web-links";
import { isFileHref, openFileLink } from "../workspace/files/file-links";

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
      <a
        href={href}
        title={`Open ${href} in Files`}
        className="text-primary underline underline-offset-2 hover:text-primary/80"
        onClick={(event) => {
          event.preventDefault();
          const error = openFileLink(href);
          if (error) toast.show({ id: "open-file-link", message: error });
        }}
      >
        {children}
      </a>
    );
  // The webview must never navigate away, so web links open in the Browser tab after a confirmation.
  if (!isWebHref(href))
    return (
      <span className="text-primary/80" title={href}>
        {children}
      </span>
    );
  return (
    <a
      href={href}
      title={href}
      className="text-primary underline underline-offset-2 hover:text-primary/80"
      onClick={(event) => {
        event.preventDefault();
        openWebLink(href);
      }}
    >
      {children}
    </a>
  );
}

const components: Components = {
  a: ({ href, children }) => <Link href={href}>{children}</Link>,
  // Remote images are blocked by the app's content policy, so show them as links.
  img: ({ src, alt }) => (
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
    <ul className="my-2 list-disc space-y-1 pl-5">{children}</ul>
  ),
  ol: ({ children, start }) => (
    <ol start={start} className="my-2 list-decimal space-y-1 pl-5">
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
  pre: ({ children }) => (
    <pre className="my-2 overflow-x-auto rounded-md bg-muted/60 p-3 font-mono text-[0.8rem] leading-5 [&>code]:bg-transparent [&>code]:p-0">
      {children}
    </pre>
  ),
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

/** Agent-written Markdown. Raw HTML is never rendered. */
export const Markdown = memo(function Markdown({
  text,
  className = "text-sm leading-6",
}: {
  text: string;
  className?: string;
}) {
  return (
    <div dir="auto" className={`min-w-0 wrap-anywhere ${className}`}>
      <ReactMarkdown
        remarkPlugins={plugins}
        components={components}
        urlTransform={urlTransform}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});
