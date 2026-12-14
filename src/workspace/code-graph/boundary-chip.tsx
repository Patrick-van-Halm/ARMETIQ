import { ChevronRight, FileCode, Folder, Network, Package } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ExtendingText } from "@/components/ui/extending-text";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/components/ui/popover";
import type { CodeNode } from "./code-graph-model";

type Boundary = NonNullable<CodeNode["boundary"]>;

// Lets the pointer cross the gap between the chip and its list.
const CLOSE_DELAY_MS = 150;

const icons: Partial<Record<CodeNode["kind"], typeof Folder>> = {
  repository: Folder,
  package: Package,
  api: Network,
};

/** A link leaving the current project. Hover or click lists what it reaches. */
export function BoundaryChip({
  label,
  boundary: { direction, width, peers },
  onFocusItem,
}: {
  label: string;
  boundary: Boundary;
  onFocusItem: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Hover opens without moving focus; a click or key press focuses the list.
  const byHover = useRef(false);
  useEffect(() => () => clearTimeout(closeTimer.current), []);

  const show = () => {
    clearTimeout(closeTimer.current);
    if (open) return;
    byHover.current = true;
    setOpen(true);
  };
  const hide = () => {
    clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setOpen(false), CLOSE_DELAY_MS);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <button
          type="button"
          aria-haspopup="dialog"
          aria-label={label}
          aria-expanded={open}
          style={{ width }}
          className={`nodrag nopan flex h-7 items-center gap-1.5 rounded-md border bg-card px-2 text-xs transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none ${open ? "border-primary text-foreground" : "border-border text-muted-foreground"}`}
          onPointerEnter={show}
          onPointerLeave={hide}
          onClick={() => {
            clearTimeout(closeTimer.current);
            byHover.current = false;
            setOpen(true);
          }}
        >
          <span className="min-w-0 flex-1 truncate text-left">
            {width < 144 ? label.slice(0, -direction.length - 1) : label}
          </span>
          <ChevronRight
            aria-hidden="true"
            className={`size-3 shrink-0 ${direction === "incoming" ? "rotate-180" : ""}`}
          />
        </button>
      </PopoverAnchor>
      <PopoverContent
        side={direction === "incoming" ? "right" : "left"}
        className="w-64 gap-1 p-1"
        aria-label={label}
        onPointerEnter={show}
        onPointerLeave={hide}
        onOpenAutoFocus={(event) => {
          if (byHover.current) event.preventDefault();
        }}
      >
        <p className="px-1.5 py-1 text-xs text-muted-foreground">{label}</p>
        <ul className="max-h-64 overflow-y-auto">
          {peers.map((peer) => {
            const Icon = icons[peer.kind] ?? FileCode;
            return (
              <li key={peer.id}>
                <button
                  type="button"
                  className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-sm hover:bg-accent/60 focus-visible:bg-accent focus-visible:outline-none"
                  onClick={() => {
                    setOpen(false);
                    onFocusItem(peer.id);
                  }}
                >
                  <Icon
                    aria-hidden="true"
                    className="size-4 shrink-0 text-muted-foreground"
                  />
                  <span className="min-w-0 flex-1">
                    <ExtendingText>{peer.label}</ExtendingText>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
