import { BookOpen, ImagePlus, Maximize2, Minimize2 } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { HoverCard } from "@/components/ui/hover-card";
import { Kbd } from "@/components/ui/kbd";
import { MAX_IMAGES } from "../engine/chat-image";
import {
  readConversationSetting,
  writeConversationSetting,
} from "./conversation-storage";

const SAVED_PROMPTS_KEYS = "Alt+P";
const SAVED_PROMPTS_HINT = "Alt+P";

/** A yes/no composer preference that is remembered on this device. */
export function useComposerFlag(key: string) {
  const [value, setValue] = useState(
    () => readConversationSetting(key) === true,
  );
  return [
    value,
    (next: boolean) => {
      setValue(next);
      writeConversationSetting(key, next);
    },
  ] as const;
}

/** Secondary controls under the message: attachments, size, saved prompts and the send key. */
export function ComposerTools({
  supportsImages,
  canMessage,
  attachDisabled,
  attachFiles,
  imageCount,
  expanded,
  onExpandedChange,
  savedPrompts,
  modifiedEnter,
  onModifiedEnterChange,
}: {
  supportsImages: boolean;
  canMessage: boolean;
  /** True while a screenshot is still being read. */
  attachDisabled: boolean;
  attachFiles: (files: File[]) => void;
  imageCount: number;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  /** Shows the saved-prompts button when the conversation can be stored. */
  savedPrompts: { open: boolean; onToggle: () => void } | null;
  modifiedEnter: boolean;
  onModifiedEnterChange: (modifiedEnter: boolean) => void;
}) {
  const imagePicker = useRef<HTMLInputElement>(null);
  const sendKey = modifiedEnter ? "Ctrl/⌘+Enter" : "Enter";
  const expandLabel = expanded ? "Collapse composer" : "Expand composer";
  return (
    <div className="flex flex-wrap items-center gap-1 px-2 pb-1">
      {supportsImages && (
        <>
          <input
            ref={imagePicker}
            type="file"
            accept="image/png,image/jpeg"
            multiple
            hidden
            onChange={(event) => {
              attachFiles(Array.from(event.currentTarget.files ?? []));
              event.currentTarget.value = "";
            }}
          />
          <HoverCard content="Attach images" side="top">
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label="Attach images"
              disabled={
                !canMessage || attachDisabled || imageCount >= MAX_IMAGES
              }
              onClick={() => imagePicker.current?.click()}
            >
              <ImagePlus aria-hidden="true" />
            </Button>
          </HoverCard>
        </>
      )}
      <HoverCard content={expandLabel} side="top">
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={expandLabel}
          aria-pressed={expanded}
          onClick={() => onExpandedChange(!expanded)}
        >
          {expanded ? (
            <Minimize2 aria-hidden="true" />
          ) : (
            <Maximize2 aria-hidden="true" />
          )}
        </Button>
      </HoverCard>
      {savedPrompts && (
        <HoverCard content={`Saved prompts (${SAVED_PROMPTS_HINT})`} side="top">
          <Button
            type="button"
            size="icon-xs"
            variant={savedPrompts.open ? "secondary" : "ghost"}
            aria-label="Saved prompts"
            aria-pressed={savedPrompts.open}
            aria-keyshortcuts={SAVED_PROMPTS_KEYS}
            onClick={savedPrompts.onToggle}
          >
            <BookOpen aria-hidden="true" />
          </Button>
        </HoverCard>
      )}
      <HoverCard
        side="top"
        align="end"
        className="text-muted-foreground"
        content={
          modifiedEnter
            ? "Enter adds a new line"
            : "Shift+Enter adds a new line"
        }
      >
        <Button
          type="button"
          size="xs"
          variant="ghost"
          className="ml-auto px-1"
          aria-label={`Send with ${sendKey}. Change send shortcut`}
          onClick={() => onModifiedEnterChange(!modifiedEnter)}
        >
          <Kbd>{sendKey}</Kbd>
        </Button>
      </HoverCard>
    </div>
  );
}
