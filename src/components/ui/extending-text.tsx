import { cn } from "cn";
import { Tooltip } from "radix-ui";
import { type CSSProperties, type ReactNode, useRef, useState } from "react";

/** Border plus padding of the extended label, so its text lines up with the original. */
const inset = { x: 9, y: 5 };

/** Single-line text that truncates, and extends in place to its full length on
 * hover when it is cut off. Use instead of `title` on truncated labels.
 * The extended label ignores the pointer so clicks reach the control beneath. */
export function ExtendingText({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState<{ height: number; style: CSSProperties }>();
  return (
    <Tooltip.Provider delayDuration={300} skipDelayDuration={100}>
      <Tooltip.Root
        open={Boolean(open)}
        onOpenChange={(next) => {
          const text = ref.current;
          if (!next || !text || text.scrollWidth <= text.clientWidth)
            return setOpen(undefined);
          const style = getComputedStyle(text);
          setOpen({
            height: text.offsetHeight,
            style: {
              font: style.font,
              letterSpacing: style.letterSpacing,
              color: style.color,
            },
          });
        }}
      >
        <Tooltip.Trigger asChild>
          <span ref={ref} className={cn("block min-w-0 truncate", className)}>
            {children}
          </span>
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content
            data-hover-card
            side="bottom"
            align="start"
            sideOffset={-((open?.height ?? 0) + inset.y)}
            alignOffset={-inset.x}
            collisionPadding={8}
            style={open?.style}
            className="pointer-events-none z-50 max-w-[min(40rem,calc(100vw-1rem))] animate-extend rounded-md border border-border bg-popover px-2 py-1 wrap-anywhere shadow-md motion-reduce:animate-none"
          >
            {children}
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  );
}
