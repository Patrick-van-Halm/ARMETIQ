import { cn } from "cn";
import type { ReactNode } from "react";

const sides = {
  // Slides out leftwards from the button's right edge.
  left: "right-0 pl-2.5 [clip-path:inset(0_0_0_100%_round_0.375rem)]",
  // Slides out rightwards, for buttons near the left edge of their container.
  right: "left-0 pr-2.5 [clip-path:inset(0_100%_0_0_round_0.375rem)]",
};

/** Label that slides out of an icon button on hover or keyboard focus, over
 * its neighbours so nothing reflows. The button needs `group/reveal relative`
 * and `hover:z-10 focus-visible:z-10`, and its icon `relative` to stay on top.
 * Pad the icon's side to clear it: `pr-9` (or `pl-9` with `side="right"`)
 * for a size-7 button. The label is at least `h-7` and centred on the
 * button, so text never touches its border on small triggers. */
export function RevealLabel({
  className,
  side = "left",
  children,
}: {
  className: string;
  side?: keyof typeof sides;
  children: ReactNode;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute top-1/2 flex min-h-[max(100%,1.75rem)] -translate-y-1/2 items-center gap-2 rounded-md border border-border bg-popover py-1 text-xs font-medium whitespace-nowrap text-popover-foreground opacity-0 shadow-sm transition-[clip-path,opacity] duration-150 ease-out group-hover/reveal:opacity-100 group-hover/reveal:[clip-path:inset(0_round_0.375rem)] group-focus-visible/reveal:opacity-100 group-focus-visible/reveal:[clip-path:inset(0_round_0.375rem)] motion-reduce:transition-none",
        sides[side],
        className,
      )}
    >
      {children}
    </span>
  );
}
