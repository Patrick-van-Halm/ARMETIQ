import { type ComponentType, lazy, Suspense } from "react";
import type { MentionContext } from "./mention-editor";

type MarkdownProps = {
  text: string;
  className?: string;
  mentions?: MentionContext | undefined;
};

function PlainText({
  text,
  className = "text-sm leading-relaxed",
}: MarkdownProps) {
  return (
    <div
      dir="auto"
      className={`min-w-0 whitespace-pre-wrap wrap-anywhere ${className}`}
    >
      {text}
    </div>
  );
}

const MarkdownRenderer = lazy<ComponentType<MarkdownProps>>(() =>
  import("./markdown").then(
    ({ Markdown }) => ({ default: Markdown }),
    () => ({ default: PlainText }),
  ),
);

export function Markdown(props: MarkdownProps) {
  return (
    <Suspense fallback={<PlainText {...props} />}>
      <MarkdownRenderer {...props} />
    </Suspense>
  );
}
