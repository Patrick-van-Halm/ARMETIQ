import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useRef,
  useState,
} from "react";
import { desktopPreferences } from "../settings/desktop-preferences";

const widthKey = "armetiq:browser-pane-width";
const minWidth = 256;
// Leave the chat beside the browser readable.
const minChat = 288;
const step = 32;

/** Holds the browser beside the chat, with a drag or arrow-key handle to resize it. */
export function BrowserSidePane({ children }: { children: ReactNode }) {
  const pane = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(
    () => Number(desktopPreferences.read(widthKey)) || 560,
  );
  const maxWidth = () =>
    Math.max(
      minWidth,
      (pane.current?.parentElement?.clientWidth ?? Number.POSITIVE_INFINITY) -
        minChat,
    );
  const resize = (next: number) => {
    const clamped = Math.round(Math.min(Math.max(next, minWidth), maxWidth()));
    setWidth(clamped);
    return clamped;
  };
  const save = (value: number) =>
    desktopPreferences.write(widthKey, String(value));

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const right = pane.current?.getBoundingClientRect().right;
    if (
      right !== undefined &&
      event.currentTarget.hasPointerCapture(event.pointerId)
    )
      resize(right - event.clientX);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const next = {
      ArrowLeft: width + step,
      ArrowRight: width - step,
      Home: maxWidth(),
      End: minWidth,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    save(resize(next));
  }

  return (
    <div
      ref={pane}
      style={{ width }}
      className="flex min-h-0 max-w-[calc(100%-18rem)] min-w-64 shrink-0"
    >
      {/* biome-ignore lint/a11y/useSemanticElements: a focusable splitter has no native element. */}
      <div
        role="separator"
        tabIndex={0}
        aria-label="Resize browser"
        aria-orientation="vertical"
        aria-valuenow={width}
        aria-valuemin={minWidth}
        title="Drag or use the arrow keys to resize"
        className="w-1.5 shrink-0 cursor-col-resize touch-none border-l border-border outline-none transition-colors hover:bg-primary/30 focus-visible:bg-ring"
        onPointerDown={(event) => {
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={onPointerMove}
        onLostPointerCapture={() => save(width)}
        onKeyDown={onKeyDown}
      />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
    </div>
  );
}
