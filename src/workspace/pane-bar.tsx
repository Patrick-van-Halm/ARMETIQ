import {
  FolderTree,
  Globe2,
  type LucideIcon,
  SquareTerminal,
  Waypoints,
} from "lucide-react";

type PaneToggle = {
  label: string;
  icon: LucideIcon;
  /** Shown text, such as "Ctrl+E". */
  shortcut: string;
  /** ARIA form, such as "Control+E". */
  keys: string;
  open: boolean;
  onToggle: () => void;
};
type Toggle = { open: boolean; onToggle: () => void } | undefined;
/** Icon toggles for the side panes; panes that are unavailable are left out.
 * Labels reveal over neighbours, so the bar never reflows under the pointer. */
export function PaneBar(panes: {
  apiMap: Toggle;
  console: Toggle;
  browser: Toggle;
  files: Toggle;
}) {
  const all: [Toggle, Omit<PaneToggle, "open" | "onToggle">][] = [
    [
      panes.apiMap,
      {
        label: "Code Graph",
        icon: Waypoints,
        shortcut: "Ctrl+G",
        keys: "Control+G",
      },
    ],
    [
      panes.console,
      {
        label: "Terminal",
        icon: SquareTerminal,
        shortcut: "Ctrl+`",
        keys: "Control+`",
      },
    ],
    [
      panes.browser,
      { label: "Browser", icon: Globe2, shortcut: "Ctrl+B", keys: "Control+B" },
    ],
    [
      panes.files,
      {
        label: "Files",
        icon: FolderTree,
        shortcut: "Ctrl+E",
        keys: "Control+E",
      },
    ],
  ];
  const items: PaneToggle[] = all.flatMap(([toggle, item]) =>
    toggle ? [{ ...item, ...toggle }] : [],
  );
  return (
    <nav aria-label="Panes" className="flex items-center justify-end gap-1">
      {items.map(({ label, icon: Icon, shortcut, keys, open, onToggle }) => (
        <button
          key={label}
          type="button"
          aria-label={label}
          aria-pressed={open}
          aria-keyshortcuts={keys}
          onClick={onToggle}
          className="group relative flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors outline-none hover:z-10 hover:text-foreground focus-visible:z-10 focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-muted aria-pressed:text-foreground"
        >
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 right-0 flex items-center gap-2 rounded-md border border-border bg-popover pr-9 pl-2.5 text-xs font-medium whitespace-nowrap text-popover-foreground shadow-sm transition-[clip-path,opacity] duration-150 ease-out [clip-path:inset(0_0_0_100%_round_0.375rem)] opacity-0 group-hover:opacity-100 group-hover:[clip-path:inset(0_round_0.375rem)] group-focus-visible:opacity-100 group-focus-visible:[clip-path:inset(0_round_0.375rem)] motion-reduce:transition-none"
          >
            {label}
            <span className="font-normal text-muted-foreground">
              {shortcut}
            </span>
          </span>
          <Icon aria-hidden="true" className="relative size-4" />
        </button>
      ))}
    </nav>
  );
}
