import type { ComponentProps, ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { HoverCard } from "@/components/ui/hover-card";

/** An icon button whose hover card names the action and its shortcut. */
export function ShortcutIconButton({
  label,
  shortcut,
  hoverLabel = label,
  align = "end",
  children,
  ...props
}: Omit<ComponentProps<typeof Button>, "aria-label" | "size" | "variant"> & {
  label: string;
  /** Shown after the label, e.g. "Shift+F7". */
  shortcut: string;
  /** Shorter visible name when the accessible label is long. */
  hoverLabel?: string;
  align?: "start" | "center" | "end";
  children: ReactNode;
}) {
  return (
    <HoverCard
      content={
        <>
          {hoverLabel}{" "}
          <span className="font-normal text-muted-foreground">{shortcut}</span>
        </>
      }
      align={align}
    >
      <Button size="icon-sm" variant="ghost" aria-label={label} {...props}>
        {children}
      </Button>
    </HoverCard>
  );
}
