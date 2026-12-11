import {
  FolderTree,
  Globe2,
  ListTodo,
  type LucideIcon,
  SquareTerminal,
  Waypoints,
} from "lucide-react";
import { RevealLabel } from "@/components/ui/reveal-label";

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
  todos: Toggle;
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
      panes.todos,
      { label: "Todos", icon: ListTodo, shortcut: "Ctrl+T", keys: "Control+T" },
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
          className="group/reveal relative flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors outline-none hover:z-10 hover:text-foreground focus-visible:z-10 focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-muted aria-pressed:text-foreground"
        >
          <RevealLabel className="pr-9">
            {label}
            <span className="font-normal text-muted-foreground">
              {shortcut}
            </span>
          </RevealLabel>
          <Icon aria-hidden="true" className="relative size-4" />
        </button>
      ))}
    </nav>
  );
}
