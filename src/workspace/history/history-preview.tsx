import type { Ref } from "react";
import { Button } from "../../components/ui/button";
import { InlineError } from "../../components/ui/inline-error";

export function HistoryPreview({
  markdown,
  copied,
  busy,
  error,
  backRef,
  onBack,
  onCopy,
}: {
  markdown: string;
  copied: boolean;
  busy: boolean;
  error: string | undefined;
  backRef: Ref<HTMLButtonElement>;
  onBack: () => void;
  onCopy: () => void;
}) {
  return (
    <>
      <div className="flex items-center justify-between gap-2 border-b border-border p-3">
        <Button size="sm" variant="ghost" ref={backRef} onClick={onBack}>
          Back to results
        </Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={onCopy}>
          {copied ? "Copied" : "Copy Markdown"}
        </Button>
      </div>
      {error && <InlineError className="m-3" message={error} />}
      <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap wrap-anywhere p-4 text-sm">
        {markdown}
      </pre>
    </>
  );
}
