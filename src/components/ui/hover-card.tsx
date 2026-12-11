import { cn } from "cn";
import { Tooltip } from "radix-ui";
import type { ReactElement, ReactNode } from "react";

/** The card's surface, shared with hover cards built outside Radix. */
export const hoverCardSurface =
  "max-w-[min(20rem,calc(100vw-1rem))] rounded-lg border border-border bg-popover px-3 py-2 text-xs whitespace-pre-line wrap-anywhere text-popover-foreground shadow-md";

/** Details card that grows out of its trigger on hover or keyboard focus, like
 * the context window card. Use for multi-line details, or a one-line note on an
 * element that isn't an icon button. Plain strings keep their line breaks.
 * The child must accept a ref and spread its props, as `Button` does.
 * The card is informational: it closes when the pointer leaves the trigger and
 * never blocks clicks on the controls it covers. */
export function HoverCard({
  content,
  children,
  side = "bottom",
  align = "start",
  className,
}: {
  content: ReactNode;
  children: ReactElement;
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
  className?: string;
}) {
  if (content === undefined || content === null || content === "")
    return children;
  return (
    <Tooltip.Provider
      delayDuration={300}
      skipDelayDuration={100}
      disableHoverableContent
    >
      <Tooltip.Root>
        <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content
            data-hover-card
            side={side}
            align={align}
            sideOffset={4}
            collisionPadding={8}
            className={cn(
              hoverCardSurface,
              "pointer-events-none z-50 origin-(--radix-tooltip-content-transform-origin) data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=delayed-open]:animate-in data-[state=delayed-open]:fade-in-0 data-[state=delayed-open]:zoom-in-95 data-[state=instant-open]:animate-in data-[state=instant-open]:fade-in-0 data-[state=instant-open]:zoom-in-95 motion-reduce:animate-none",
              className,
            )}
          >
            {content}
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  );
}
