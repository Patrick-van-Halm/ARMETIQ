import {
  AtSign,
  GitCompare,
  ListPlus,
  Replace,
  Save,
  Search,
  Undo2,
} from "lucide-react";
import type { Ref } from "react";
import { Button } from "@/components/ui/button";
import { ExtendingText } from "@/components/ui/extending-text";
import { HoverCard } from "@/components/ui/hover-card";
import type { TodoCapture } from "../../todos/todo-capture";
import type { EditorSearchMode } from "./editor-search";
import type { LineRange } from "./file-position";
import { dropMention, mentionToken } from "./mention-drag";

function Shortcut({ children }: { children: string }) {
  return <span className="font-normal text-muted-foreground">{children}</span>;
}

const linesLabel = ({ start, end }: LineRange) =>
  end > start ? `lines ${start}–${end}` : `line ${start}`;

type FileToolbarProps = {
  path: string;
  hasText: boolean;
  editable: boolean;
  dirty: boolean;
  saving: boolean;
  conflict: boolean;
  compareDisabled: boolean;
  selection?: LineRange | undefined;
  canMention: boolean;
  findTrigger: Ref<HTMLButtonElement>;
  onFind: (mode: EditorSearchMode) => void;
  onCompare: () => void;
  onClearSelection: () => void;
  onCaptureTodo?: ((capture: TodoCapture) => void) | undefined;
  onRevert: () => void;
  onSave: () => void;
};

export function FileToolbar({
  path,
  hasText,
  editable,
  dirty,
  saving,
  conflict,
  compareDisabled,
  selection,
  canMention,
  findTrigger,
  onFind,
  onCompare,
  onClearSelection,
  onCaptureTodo,
  onRevert,
  onSave,
}: FileToolbarProps) {
  return (
    <div className="flex min-h-9 flex-wrap items-center gap-1 border-b border-border px-2 py-1">
      <h3 className="mr-auto min-w-0 font-mono text-xs">
        <ExtendingText>{path}</ExtendingText>
      </h3>
      {dirty && (
        <span className="shrink-0 text-xs text-muted-foreground">
          {saving ? "Saving…" : "Unsaved"}
        </span>
      )}
      {hasText && (
        <>
          <HoverCard
            content={
              <>
                Find in file <Shortcut>Ctrl+F</Shortcut>
              </>
            }
            align="end"
          >
            <Button
              ref={findTrigger}
              size="icon-sm"
              variant="ghost"
              aria-label="Find in file"
              aria-keyshortcuts="Control+F Meta+F"
              onClick={() => onFind("find")}
            >
              <Search aria-hidden="true" />
            </Button>
          </HoverCard>
          {editable && (
            <HoverCard
              content={
                <>
                  Replace in file <Shortcut>Ctrl+H</Shortcut>
                </>
              }
              align="end"
            >
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Replace in file"
                aria-keyshortcuts="Control+H Meta+H"
                onClick={() => onFind("replace")}
              >
                <Replace aria-hidden="true" />
              </Button>
            </HoverCard>
          )}
          <HoverCard content="Go to line (Ctrl+G)">
            <Button
              size="sm"
              variant="ghost"
              aria-keyshortcuts="Control+G Meta+G"
              onClick={() => onFind("line")}
            >
              Go to line
            </Button>
          </HoverCard>
          <HoverCard content={"Compare changes"} align="end">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Compare changes"
              disabled={compareDisabled}
              onClick={onCompare}
            >
              <GitCompare aria-hidden="true" />
            </Button>
          </HoverCard>
        </>
      )}
      {selection && (
        <HoverCard content="Clear selected lines">
          <Button size="sm" variant="ghost" onClick={onClearSelection}>
            Clear
          </Button>
        </HoverCard>
      )}
      {selection && onCaptureTodo && (
        <HoverCard content={`Save ${linesLabel(selection)} to TODO`}>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Save to TODO"
            onClick={() =>
              onCaptureTodo({
                kind: "file",
                path,
                start: selection.start,
                end: selection.end,
                unsaved: dirty,
              })
            }
          >
            <ListPlus aria-hidden="true" />
          </Button>
        </HoverCard>
      )}
      {canMention && (
        <HoverCard
          content={
            selection
              ? `Mention ${linesLabel(selection)} in the prompt`
              : "Mention this file. Select line numbers to mention a range."
          }
        >
          <Button
            size="sm"
            variant="ghost"
            onClick={() => dropMention([mentionToken(path, false, selection)])}
          >
            <AtSign aria-hidden="true" />
            {selection
              ? `L${selection.start}${selection.end > selection.start ? `–${selection.end}` : ""}`
              : "Mention"}
          </Button>
        </HoverCard>
      )}
      {dirty && (
        <>
          <HoverCard content={"Revert to the version on disk"} align="end">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Revert changes"
              disabled={saving}
              onClick={onRevert}
            >
              <Undo2 aria-hidden="true" />
            </Button>
          </HoverCard>
          <HoverCard content="Save (Ctrl+S)" align="end">
            <Button
              size="sm"
              aria-keyshortcuts="Control+S Meta+S"
              disabled={saving || conflict}
              onClick={onSave}
            >
              <Save aria-hidden="true" /> Save
            </Button>
          </HoverCard>
        </>
      )}
    </div>
  );
}
