import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useToast } from "../components/ui/toast";
import { errorText } from "../engine/pi-events";
import { onMentionDrag, onMentionDrop } from "../workspace/files/mention-drag";
import { droppedMention } from "./mention-lookup";

/**
 * Turns files dragged from the file tree or the desktop onto the composer into mentions.
 * Returns whether a drag is currently over the composer.
 */
export function useMentionDrop({
  prompt,
  editable,
  root,
  sessionId,
  processId,
  insertMentions,
}: {
  prompt: RefObject<HTMLDivElement | null>;
  editable: boolean;
  root: string | undefined;
  sessionId: string;
  processId: string;
  insertMentions: (mentions: string[]) => void;
}) {
  const listId = useId();
  const toast = useToast();
  const [dragging, setDragging] = useState(false);
  const dropRef = useRef<(mentions: string[]) => void>(undefined);
  const dropOrigin = useRef<{ root: string | undefined; toastId: string }>(
    undefined,
  );
  useLayoutEffect(() => {
    if (!editable) return;
    // Each editable session/workspace visit has its own identity, even after switching back.
    dropOrigin.current = {
      root,
      toastId: `${listId}-dropped-mentions-${sessionId}-${processId}`,
    };
    return () => {
      dropOrigin.current = undefined;
    };
  }, [editable, root, listId, sessionId, processId]);
  useLayoutEffect(() => {
    dropRef.current = (mentions) => {
      if (editable && mentions.length) insertMentions(mentions);
    };
  });
  useEffect(() => {
    function dropNativePaths(paths: string[]) {
      const origin = dropOrigin.current;
      const editor = prompt.current;
      if (!origin || !editor || !paths.length) return;
      if (!origin.root) {
        dropRef.current?.(paths.map((path) => droppedMention(path)));
        return;
      }
      const isCurrent = () =>
        dropOrigin.current === origin &&
        prompt.current === editor &&
        editor.getClientRects().length > 0;
      toast.dismiss(origin.toastId);
      void invoke<string[]>("prepare_dropped_mentions", {
        root: origin.root,
        paths,
      }).then(
        (targets) => {
          if (isCurrent())
            dropRef.current?.(
              targets.map((path) => droppedMention(path, origin.root)),
            );
        },
        (error: unknown) => {
          if (!isCurrent()) return;
          toast.show({
            id: origin.toastId,
            tone: "error",
            message: "Could not add dropped files",
            detail: errorText(error, "Try adding the files with an @ mention."),
          });
        },
      );
    }
    // Native drops report physical pixels; in-app drags report CSS pixels.
    const over = (x: number, y: number, scale = window.devicePixelRatio) => {
      const box = prompt.current?.closest("form")?.getBoundingClientRect();
      return Boolean(
        box?.width &&
          x / scale >= box.left &&
          x / scale <= box.right &&
          y / scale >= box.top &&
          y / scale <= box.bottom,
      );
    };
    const stopDrag = onMentionDrag((at) =>
      setDragging(Boolean(at && over(at.x, at.y, 1))),
    );
    const stopDrop = onMentionDrop((mentions, at) => {
      if (at ? over(at.x, at.y, 1) : prompt.current?.offsetParent)
        dropRef.current?.(mentions);
    });
    const listening = getCurrentWebview()
      .onDragDropEvent(({ payload }) => {
        if (payload.type === "leave") setDragging(false);
        else {
          const inside = over(payload.position.x, payload.position.y);
          setDragging(payload.type !== "drop" && inside);
          if (payload.type === "drop" && inside) dropNativePaths(payload.paths);
        }
      })
      .catch(() => undefined);
    return () => {
      stopDrag();
      stopDrop();
      void listening.then((unlisten) => unlisten?.());
    };
  }, [prompt, toast]);
  return dragging;
}
