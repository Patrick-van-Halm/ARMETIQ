import {
  type KeyboardEvent,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { HoverCard } from "@/components/ui/hover-card";
import { desktopPreferences } from "../settings/desktop-preferences";

const minWidth = 256;
const minChat = 400;
const step = 32;

function useContainerSize() {
  const pane = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const parent = pane.current?.parentElement;
    if (!parent) return;
    const measure = () =>
      setSize({ width: parent.clientWidth, height: parent.clientHeight });
    const observer = new ResizeObserver(measure);
    observer.observe(parent);
    measure();
    return () => observer.disconnect();
  }, []);
  return { pane, ...size };
}

/** Holds a pane beside the chat, with a drag or arrow-key handle to resize it. */
export function SidePane({
  label,
  widthKey,
  defaultWidth = 560,
  left = false,
  expanded = false,
  children,
}: {
  /** Names the resize handle, such as "Resize browser". */
  label: string;
  /** Where the chosen width is remembered. */
  widthKey: string;
  defaultWidth?: number;
  left?: boolean;
  /** Fill the space instead, for example while the pane covers the chat. */
  expanded?: boolean;
  children: ReactNode;
}) {
  const { pane, width, height } = useContainerSize();
  const stacked = !left && width < minWidth + minChat;
  const heightKey = `${widthKey}:height`;
  const [savedWidth, setWidth] = useState(() =>
    Number(desktopPreferences.read(widthKey)),
  );
  const [savedHeight, setHeight] = useState(() =>
    Number(desktopPreferences.read(heightKey)),
  );
  const sidebar = width >= 1024 ? 272 : width >= 640 ? 240 : width * 0.32;
  const min = stacked
    ? Math.min(140, Math.floor(height / 3))
    : left
      ? 160
      : minWidth;
  const max = Math.max(
    min,
    stacked
      ? Math.floor(height * 0.55)
      : left
        ? Math.floor(width * 0.45)
        : width - minChat,
  );
  const clamp = (value: number) =>
    Math.round(Math.min(max, Math.max(min, value)));
  const size = clamp(
    stacked
      ? savedHeight || height * 0.35
      : savedWidth || (left ? sidebar : defaultWidth),
  );
  const resize = (next: number) =>
    (stacked ? setHeight : setWidth)(clamp(next));
  const save = (next: number) =>
    desktopPreferences.write(
      stacked ? heightKey : widthKey,
      String(clamp(next)),
    );

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const increase = stacked ? "ArrowUp" : left ? "ArrowRight" : "ArrowLeft";
    const decrease = stacked ? "ArrowDown" : left ? "ArrowLeft" : "ArrowRight";
    const next = {
      [increase]: size + step,
      [decrease]: size - step,
      Home: left ? min : max,
      End: left ? max : min,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    resize(next);
    save(next);
  }

  if (expanded)
    return (
      <div ref={pane} className="flex min-h-0 min-w-0 flex-1 flex-col">
        {children}
      </div>
    );
  return (
    <div
      ref={pane}
      data-stacked={stacked || undefined}
      style={stacked ? { height: size } : { width: size }}
      className={`flex min-h-0 min-w-0 shrink-0 ${stacked ? "flex-col" : left ? "flex-row-reverse" : ""}`}
    >
      <HoverCard
        content="Drag or use the arrow keys to resize"
        side={stacked ? "top" : left ? "right" : "left"}
        align="center"
      >
        {/* biome-ignore lint/a11y/useSemanticElements: a focusable splitter has no native element. */}
        <div
          role="separator"
          tabIndex={0}
          aria-label={label}
          aria-orientation={stacked ? "horizontal" : "vertical"}
          aria-valuenow={size}
          aria-valuemin={min}
          aria-valuemax={max}
          className={`shrink-0 touch-none border-border outline-none transition-colors hover:bg-primary/30 focus-visible:bg-ring ${stacked ? "h-1.5 cursor-row-resize border-t" : left ? "relative z-10 w-px cursor-col-resize bg-border after:absolute after:inset-y-0 after:-inset-x-[3px] focus-visible:after:bg-ring" : "w-1.5 cursor-col-resize border-l"}`}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
            const bounds = pane.current?.getBoundingClientRect();
            if (!bounds) return;
            resize(
              stacked
                ? bounds.bottom - event.clientY
                : left
                  ? event.clientX - bounds.left
                  : bounds.right - event.clientX,
            );
          }}
          onLostPointerCapture={() => save(size)}
          onKeyDown={onKeyDown}
        />
      </HoverCard>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
    </div>
  );
}
