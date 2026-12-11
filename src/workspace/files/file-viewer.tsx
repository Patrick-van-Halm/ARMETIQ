import { invoke } from "@tauri-apps/api/core";
import { AtSign, Save, Undo2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { ExtendingText } from "@/components/ui/extending-text";
import { HoverCard } from "@/components/ui/hover-card";
import { InlineError } from "@/components/ui/inline-error";
import { RevealLabel } from "@/components/ui/reveal-label";
import { CodeEditor, type LineRange } from "./code-editor";
import { useFileDraft } from "./file-draft";
import { MediaPreview } from "./media-preview";
import { dropMention, mentionToken } from "./mention-drag";

type Preview = {
  text: string | null;
  size: number;
  truncated: boolean;
  editable: boolean;
  /** MIME type of an image, audio, video or PDF the webview can show. */
  media?: string;
};
type Loaded = { path: string; preview?: Preview; error?: string };

const kb = (bytes: number) => `${Math.ceil(bytes / 1024).toLocaleString()} KB`;

type Lines = LineRange & { path: string };

const linesLabel = ({ start, end }: Lines) =>
  end > start ? `lines ${start}–${end}` : `line ${start}`;

export function FileViewer({
  workspaceRoot,
  canMention,
  readOnly,
  path,
  refresh,
  onSaved,
  onClose,
}: {
  workspaceRoot: string;
  canMention: boolean;
  readOnly: boolean;
  path: string;
  refresh: number;
  onSaved: () => void;
  onClose: () => void;
}) {
  const [loaded, setLoaded] = useState<Loaded>();
  const [attempt, setAttempt] = useState(0);
  const [picked, setPicked] = useState<Lines>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt and refresh trigger a reload.
  useEffect(() => {
    let current = true;
    void invoke<Preview>("read_workspace_file", {
      workspaceRoot,
      path,
    }).then(
      (preview) => current && setLoaded({ path, preview }),
      (error: unknown) => current && setLoaded({ path, error: String(error) }),
    );
    return () => {
      current = false;
    };
  }, [workspaceRoot, path, attempt, refresh]);
  const shown = loaded?.path === path ? loaded : undefined;
  const preview = shown?.preview;
  const draft = useFileDraft({
    workspaceRoot,
    path,
    disk: preview?.text,
    onSaved: (text) => {
      setLoaded((current) =>
        current?.path === path && current.preview
          ? { path, preview: { ...current.preview, text } }
          : current,
      );
      onSaved();
    },
  });
  const editable = !readOnly && Boolean(preview?.editable);
  const lineCount = draft.text?.split("\n").length ?? 0;
  const selection =
    picked?.path === path && picked.end <= lineCount ? picked : undefined;
  const save = () => void draft.save();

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
  else if (preview.media)
    body = (
      <MediaPreview
        workspaceRoot={workspaceRoot}
        path={path}
        mime={preview.media}
        refresh={refresh}
      />
    );
  else if (draft.text === null)
    body = (
      <p className="p-3 text-sm text-muted-foreground">
        This file is binary ({kb(preview.size)}) and can't be shown as text.
      </p>
    );
  else
    body = (
      <CodeEditor
        path={path}
        text={draft.text}
        canMention={canMention}
        selection={selection}
        onSelect={(range) => setPicked(range && { path, ...range })}
        onEdit={editable ? draft.edit : undefined}
        onSave={save}
      />
    );

  return (
    <section
      aria-label={`File ${path}`}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border pr-1 pl-3">
        <h3 className="min-w-0 font-mono text-xs">
          <ExtendingText>{path}</ExtendingText>
        </h3>
        {draft.dirty && (
          <span className="shrink-0 text-xs text-muted-foreground">
            {draft.saving ? "Saving…" : "Unsaved"}
          </span>
        )}
        <span className="flex-1" />
        {canMention && selection && (
          <HoverCard content="Clear line selection">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setPicked(undefined)}
            >
              Clear
            </Button>
          </HoverCard>
        )}
        {canMention && (
          <HoverCard
            content={
              selection
                ? `Mention ${linesLabel(selection)} in the prompt`
                : "Mention this file in the prompt. Click or drag over line numbers to mention lines."
            }
          >
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                dropMention([mentionToken(path, false, selection)])
              }
            >
              <AtSign aria-hidden="true" />
              {selection
                ? `Mention ${selection.end > selection.start ? `L${selection.start}–${selection.end}` : `L${selection.start}`}`
                : "Mention"}
            </Button>
          </HoverCard>
        )}
        {draft.dirty && (
          <>
            <HoverCard content="Discard your changes and show the file on disk">
              <Button
                size="sm"
                variant="ghost"
                disabled={draft.saving}
                onClick={() => {
                  draft.revert();
                  setAttempt((n) => n + 1);
                }}
              >
                <Undo2 aria-hidden="true" />
                Revert
              </Button>
            </HoverCard>
            <HoverCard content="Save (Ctrl+S)">
              <Button
                size="sm"
                aria-keyshortcuts="Control+S Meta+S"
                disabled={draft.saving}
                onClick={save}
              >
                <Save aria-hidden="true" />
                Save
              </Button>
            </HoverCard>
          </>
        )}
        <HoverCard
          content={
            draft.dirty
              ? "Close file. Unsaved changes are kept until you reopen it."
              : undefined
          }
          align="end"
        >
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Close file"
            onClick={onClose}
            className="group/reveal relative hover:z-10 focus-visible:z-10"
          >
            {!draft.dirty && (
              <RevealLabel className="pr-9">Close file</RevealLabel>
            )}
            <X aria-hidden="true" className="relative" />
          </Button>
        </HoverCard>
      </div>
      {draft.conflict ? (
        <div className="border-b border-border p-2">
          <InlineError
            compact
            message="This file changed on disk after you started editing."
            detail="Save over it with your version, or Revert to load the version on disk."
            action={{
              label: "Overwrite",
              disabled: draft.saving,
              onClick: () => void draft.save(true),
            }}
          />
        </div>
      ) : (
        draft.error && (
          <div className="border-b border-border p-2">
            <InlineError
              compact
              message="Could not save this file."
              detail={draft.error.detail}
              action={{
                label: "Try again",
                disabled: draft.saving,
                onClick: save,
              }}
            />
          </div>
        )
      )}
      {preview?.truncated && (
        <p className="border-b border-border px-3 py-1.5 text-xs text-muted-foreground">
          Showing the first {kb(512 * 1024)} of {kb(preview.size)}.
          {readOnly ? "" : " Files this large open read-only."}
        </p>
      )}
      <div className="min-h-0 flex-1 overflow-auto">{body}</div>
    </section>
  );
}
