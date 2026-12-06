import { invoke } from "@tauri-apps/api/core";
import { AtSign, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/inline-error";
import { dropMention, mentionToken } from "./mention-drag";

type Preview = { text: string | null; size: number; truncated: boolean };
type Loaded = { path: string; preview?: Preview; error?: string };

const kb = (bytes: number) => `${Math.ceil(bytes / 1024).toLocaleString()} KB`;

export function FileViewer({
  sessionId,
  processId,
  path,
  refresh,
  onClose,
}: {
  sessionId: string;
  processId: string;
  path: string;
  refresh: number;
  onClose: () => void;
}) {
  const [loaded, setLoaded] = useState<Loaded>();
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt and refresh trigger a reload.
  useEffect(() => {
    let current = true;
    void invoke<Preview>("read_workspace_file", {
      sessionId,
      processId,
      path,
    }).then(
      (preview) => current && setLoaded({ path, preview }),
      (error: unknown) => current && setLoaded({ path, error: String(error) }),
    );
    return () => {
      current = false;
    };
  }, [sessionId, processId, path, attempt, refresh]);
  const shown = loaded?.path === path ? loaded : undefined;
  const preview = shown?.preview;
  const lines = preview?.text?.split("\n") ?? [];

  let body = null;
  if (shown?.error)
    body = (
      <div className="p-3">
        <InlineError
          compact
          message="Could not open this file."
          detail={shown.error}
          action={{
            label: "Try again",
            onClick: () => setAttempt((n) => n + 1),
          }}
        />
      </div>
    );
  else if (!preview)
    body = (
      <p role="status" className="p-3 text-sm text-muted-foreground">
        Opening file…
      </p>
    );
  else if (preview.text === null)
    body = (
      <p className="p-3 text-sm text-muted-foreground">
        This file is binary ({kb(preview.size)}) and can't be shown as text.
      </p>
    );
  else
    body = (
      <div className="flex min-w-max font-mono text-xs leading-5">
        <pre
          aria-hidden="true"
          className="sticky left-0 shrink-0 border-r border-border bg-background px-2 text-right text-muted-foreground select-none"
        >
          {lines.map((_, index) => index + 1).join("\n")}
        </pre>
        <pre className="px-3">{preview.text}</pre>
      </div>
    );

  return (
    <section
      aria-label={`File ${path}`}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border pr-1 pl-3">
        <h3 className="min-w-0 flex-1 truncate font-mono text-xs" title={path}>
          {path}
        </h3>
        <Button
          size="sm"
          variant="ghost"
          title="Mention this file in the prompt"
          onClick={() => dropMention([mentionToken(path, false)])}
        >
          <AtSign aria-hidden="true" /> Mention
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Close file"
          title="Close file"
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </Button>
      </div>
      {preview?.truncated && (
        <p className="border-b border-border px-3 py-1.5 text-xs text-muted-foreground">
          Showing the first {kb(512 * 1024)} of {kb(preview.size)}.
        </p>
      )}
      <div className="min-h-0 flex-1 overflow-auto">{body}</div>
    </section>
  );
}
