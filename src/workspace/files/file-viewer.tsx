import { invoke } from "@tauri-apps/api/core";
import {
  type KeyboardEvent,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { InlineError } from "@/components/ui/inline-error";
import { useToast } from "@/components/ui/toast";
import type { TodoCapture } from "../../todos/todo-capture";
import { CodeEditor, type EditorJump } from "./code-editor";
import { EditorSearch, type EditorSearchMode } from "./editor-search";
import { FileDiffView } from "./file-diff";
import { toLf, useDirtyFilePaths, useFileDraft } from "./file-draft";
import {
  type LineRange,
  lineOffsets,
  readPosition,
  writePosition,
} from "./file-position";
import { useFilePreview } from "./file-preview";
import { FileTabs } from "./file-tabs";
import { FileToolbar } from "./file-toolbar";
import { MediaPreview } from "./media-preview";
import type { WorkspaceFiles } from "./workspace-files";

const kb = (bytes: number) => `${Math.ceil(bytes / 1024).toLocaleString()} KB`;

type ViewerProps = {
  workspaceRoot: string;
  canMention: boolean;
  readOnly: boolean;
  path: string;
  refresh: number;
  onSaved: () => void;
  onCaptureTodo?: (capture: TodoCapture) => void;
  onClose: () => void;
  files: WorkspaceFiles;
  /** The preview covers the chat column. */
  expanded: boolean;
  onToggleExpand: () => void;
};

export function FileViewer(props: ViewerProps) {
  const dirty = useDirtyFilePaths(props.workspaceRoot);
  return (
    <section
      aria-label={`File ${props.path}`}
      className="@container flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <FileTabs
        files={props.files}
        dirty={dirty}
        expanded={props.expanded}
        onToggleExpand={props.onToggleExpand}
      />
      <FileDocument key={props.path} {...props} />
    </section>
  );
}

type Version = { name: string; text: string; kind: "disk" | "base" | "git" };
type Comparison = "loading" | Version | { error: string };

function FileDocument({
  workspaceRoot,
  canMention,
  readOnly,
  path,
  refresh,
  onSaved,
  onCaptureTodo,
  files,
}: ViewerProps) {
  const loaded = useFilePreview(workspaceRoot, path, refresh);
  const preview = loaded.preview;
  const draft = useFileDraft({
    workspaceRoot,
    path,
    disk: preview?.text,
    onSaved: (text) => {
      loaded.saved(text);
      onSaved();
    },
  });
  const toast = useToast();
  const notifyDiskChange = useEffectEvent(() => {
    if (draft.conflict || draft.saving) return;
    toast.show({
      id: `file-preview-changed:${workspaceRoot}:${path}`,
      message: "File changed on disk",
      detail: path,
      tone: "info",
    });
  });
  const diskChanges = loaded.diskChanges ?? 0;
  useEffect(() => {
    if (diskChanges > 0) notifyDiskChange();
  }, [diskChanges]);

  const editable =
    !readOnly &&
    (Boolean(preview?.editable) || (draft.dirty && Boolean(loaded.error)));
  const [position] = useState(() => readPosition(workspaceRoot, path));
  const [picked, setPicked] = useState<LineRange | undefined>(
    position.selection ?? undefined,
  );
  const [jump, setJump] = useState<EditorJump>();
  const [targetVisit, setTargetVisit] = useState<number>();
  const [find, setFind] = useState<EditorSearchMode>();
  const [comparison, setComparison] = useState<Comparison>();
  const [showCompare, setShowCompare] = useState(false);
  const [scrollPosition, setScrollPosition] = useState(position);
  const view = useRef<HTMLDivElement>(null);
  const findTrigger = useRef<HTMLButtonElement>(null);
  const [cursor, setCursor] = useState(position.from ?? 0);

  const setSelection = (range: LineRange | undefined) => {
    setPicked(range);
    writePosition(workspaceRoot, path, { selection: range ?? null });
  };
  if (
    files.target &&
    files.target.visit !== targetVisit &&
    draft.text !== null
  ) {
    const offsets = lineOffsets(draft.text, files.target.location);
    setTargetVisit(files.target.visit);
    setShowCompare(false);
    setPicked({
      start: offsets.start,
      end: offsets.end,
      anchor: offsets.start,
    });
    setJump({ ...offsets, line: offsets.start });
  }

  useLayoutEffect(() => {
    if (targetVisit === undefined || !jump) return;
    writePosition(workspaceRoot, path, { from: jump.from, to: jump.to });
  }, [targetVisit, jump, workspaceRoot, path]);

  const selection =
    picked && picked.end <= (draft.text?.split("\n").length ?? 0)
      ? picked
      : undefined;
  const save = () => void draft.save();
  const openFind = (mode: EditorSearchMode) => {
    setShowCompare(false);
    setFind(mode);
  };
  const closeFind = () => {
    setFind(undefined);
    findTrigger.current?.focus();
  };
  const editorKeys = (event: KeyboardEvent) => {
    if (event.defaultPrevented) return;
    const key = event.key.toLowerCase();
    if (event.altKey && (key === "arrowleft" || key === "arrowright")) {
      event.preventDefault();
      event.stopPropagation();
      files.step(key === "arrowleft" ? -1 : 1);
    }
    if (
      (!event.ctrlKey && !event.metaKey) ||
      event.altKey ||
      draft.text === null
    )
      return;
    if (key === "f" || key === "g" || (key === "h" && editable)) {
      event.preventDefault();
      event.stopPropagation();
      openFind(key === "f" ? "find" : key === "g" ? "line" : "replace");
    } else if (key === "s" && !event.shiftKey && draft.dirty) {
      event.preventDefault();
      event.stopPropagation();
      save();
    }
  };

  const compare = (disk = false) => {
    if (view.current) {
      setScrollPosition({
        ...readPosition(workspaceRoot, path),
        top: view.current.scrollTop,
        left: view.current.scrollLeft,
      });
    }
    setShowCompare(true);
    setFind(undefined);
    if (disk && preview?.text != null) {
      setComparison({
        name: "Disk now",
        text: toLf(preview.text),
        kind: "disk",
      });
    } else if (draft.base !== undefined && !disk) {
      setComparison({
        name: "Before your edits",
        text: toLf(draft.base),
        kind: "base",
      });
    } else if (!disk) {
      setComparison("loading");
      void invoke<string | null>("read_workspace_file_base", {
        workspaceRoot,
        path,
      }).then(
        (text) =>
          setComparison({
            name: text === null ? "New file" : "Git HEAD",
            text: toLf(text ?? ""),
            kind: "git",
          }),
        (error: unknown) => setComparison({ error: String(error) }),
      );
    }
  };
  const before =
    comparison && comparison !== "loading" && "text" in comparison
      ? comparison.kind === "disk" && preview?.text != null
        ? { ...comparison, text: toLf(preview.text) }
        : comparison
      : undefined;

  let body: React.ReactNode;
  if (draft.text !== null && (!preview?.media || draft.dirty)) {
    body = (
      <CodeEditor
        path={path}
        text={draft.text}
        selectable={canMention || Boolean(onCaptureTodo)}
        selection={selection}
        onSelect={setSelection}
        onEdit={editable ? draft.edit : undefined}
        onSave={save}
        scroller={view}
        position={scrollPosition}
        jump={jump}
        onPosition={(value) => {
          if (value.from !== undefined) setCursor(value.from);
          writePosition(workspaceRoot, path, value);
        }}
      />
    );
  } else if (preview?.media) {
    body = (
      <MediaPreview
        workspaceRoot={workspaceRoot}
        path={path}
        mime={preview.media}
        refresh={diskChanges}
      />
    );
  } else if (preview) {
    body = (
      <p className="p-3 text-sm text-muted-foreground">
        This file is binary ({kb(preview.size)}) and can’t be shown as text.
      </p>
    );
  } else if (!loaded.error) {
    body = (
      <p role="status" className="p-3 text-sm text-muted-foreground">
        Opening file…
      </p>
    );
  }

  return (
    // aislop-ignore-next-line jsx-a11y/no-noninteractive-element-interactions -- delegate editor shortcuts from focused controls without capturing chat input.
    <section
      aria-label="File document"
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      onKeyDown={editorKeys}
    >
      <FileToolbar
        path={path}
        hasText={draft.text !== null}
        editable={editable}
        dirty={draft.dirty}
        saving={draft.saving}
        conflict={draft.conflict}
        compareDisabled={Boolean(preview?.truncated)}
        selection={selection}
        canMention={canMention}
        findTrigger={findTrigger}
        onFind={openFind}
        onCompare={() => compare()}
        onClearSelection={() => setSelection(undefined)}
        onCaptureTodo={onCaptureTodo}
        onRevert={() => {
          draft.revert();
          setShowCompare(false);
          loaded.reload();
        }}
        onSave={save}
      />
      {loaded.error && (
        <div className="border-b border-border p-2">
          <InlineError
            compact
            message={
              draft.dirty
                ? "Could not read the file on disk. Your edits are still here."
                : "Could not open this file."
            }
            detail={loaded.error}
            action={{ label: "Try again", onClick: loaded.reload }}
          />
        </div>
      )}
      {!draft.recoverable && draft.dirty && (
        <p
          role="alert"
          className="border-b border-border p-2 text-xs text-destructive"
        >
          Could not back up this draft. Save the file before closing ARMETIQ.
        </p>
      )}
      {draft.conflict ? (
        <div className="border-b border-border p-2">
          <InlineError
            compact
            message="This file changed on disk. Your edits are intact."
            detail={
              before?.kind === "disk" && showCompare
                ? "Review the comparison before overwriting. Revert to keep the disk version."
                : "Compare your edits with the disk version before choosing what to keep."
            }
            action={
              showCompare &&
              before?.kind === "disk" &&
              !loaded.error &&
              preview?.text != null
                ? {
                    label: "Overwrite disk",
                    disabled: draft.saving,
                    onClick: () => {
                      if (preview.text !== null) void draft.save(preview.text);
                    },
                  }
                : {
                    label: "Compare with disk",
                    disabled: Boolean(loaded.error) || preview?.text == null,
                    onClick: () => compare(true),
                  }
            }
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
          Showing the first {kb(512 * 1024)} of {kb(preview.size)}. Files this
          large open read-only.
        </p>
      )}
      {find && draft.text !== null && (
        <EditorSearch
          key={find}
          mode={find}
          text={draft.text}
          cursor={cursor}
          onEdit={editable ? draft.edit : undefined}
          onClose={closeFind}
          onJump={(next) => {
            setJump(next);
            setSelection({
              anchor: next.line,
              start: next.line,
              end: next.line,
            });
          }}
        />
      )}
      {showCompare && before && draft.text !== null ? (
        <FileDiffView
          before={before.text}
          after={draft.text}
          beforeLabel={before.name}
          afterLabel={draft.dirty ? "Your edits" : "Working copy"}
          onClose={() => {
            setJump(undefined);
            setShowCompare(false);
          }}
        />
      ) : (
        <>
          {showCompare && comparison === "loading" && (
            <p
              className="border-b border-border p-2 text-xs text-muted-foreground"
              role="status"
            >
              Loading comparison…
            </p>
          )}
          {showCompare &&
            comparison &&
            typeof comparison !== "string" &&
            "error" in comparison && (
              <div className="border-b border-border p-2">
                <InlineError
                  compact
                  message="Could not load comparison."
                  detail={comparison.error}
                  action={{
                    label: "Dismiss",
                    onClick: () => setShowCompare(false),
                  }}
                />
              </div>
            )}
          <div
            ref={view}
            className="min-h-0 flex-1 overflow-auto"
            onScroll={(event) => {
              writePosition(workspaceRoot, path, {
                top: event.currentTarget.scrollTop,
                left: event.currentTarget.scrollLeft,
              });
            }}
          >
            {body}
          </div>
        </>
      )}
    </section>
  );
}
