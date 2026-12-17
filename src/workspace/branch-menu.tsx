import { invoke } from "@tauri-apps/api/core";
import { Check, ChevronDown, GitBranch, LoaderCircle } from "lucide-react";
import { type KeyboardEvent, useRef, useState } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { HoverCard } from "@/components/ui/hover-card";
import { Input } from "@/components/ui/input";
import { useToast } from "../components/ui/toast";
import { errorText } from "../engine/pi-events";

type Branch = { name: string; current: boolean; elsewhere: string | null };

/** The header's branch pill; opens a filterable list of local branches to switch to. */
export function BranchMenu({
  root,
  branch,
  details,
  disabledReason,
}: {
  root: string;
  branch: string;
  /** Shown on hover, such as the checkout path. */
  details: string;
  /** Why switching is unavailable right now, such as a running reply. */
  disabledReason: string | undefined;
}) {
  const toast = useToast();
  const [branches, setBranches] = useState<Branch[] | string>();
  const [query, setQuery] = useState("");
  const [switching, setSwitching] = useState<string>();
  const [open, setOpen] = useState(false);
  const filterInput = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const filter = query.trim().toLowerCase();
  const shown = Array.isArray(branches)
    ? branches.filter(({ name }) => name.toLowerCase().includes(filter))
    : [];

  function load(next: boolean) {
    setOpen(next);
    if (!next) return;
    setQuery("");
    setBranches(undefined);
    // The menu focuses itself first; move focus to the filter so typing filters.
    requestAnimationFrame(() => filterInput.current?.focus());
    invoke<Branch[]>("workspace_branches", { root })
      .then(setBranches)
      .catch((error: unknown) =>
        setBranches(errorText(error, "Could not list branches.")),
      );
  }

  function choose(name: string) {
    setSwitching(name);
    invoke("switch_workspace_branch", { root, branch: name })
      .then(() =>
        toast.show({
          id: "switch-branch",
          tone: "success",
          message: `Switched to ${name}`,
        }),
      )
      .catch((error: unknown) =>
        toast.show({
          id: "switch-branch",
          tone: "error",
          message: errorText(error, `Could not switch to ${name}.`),
        }),
      )
      .finally(() => setSwitching(undefined));
  }

  // Typing filters the list; arrow keys move into it.
  function onFilterKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") return;
    event.stopPropagation();
    if (event.key === "ArrowDown") {
      event.preventDefault();
      list.current
        ?.querySelector<HTMLElement>("[role=menuitem]:not([data-disabled])")
        ?.focus();
    }
    if (event.key === "Enter" && shown[0] && !shown[0].elsewhere) {
      event.preventDefault();
      setOpen(false);
      if (!shown[0].current) choose(shown[0].name);
    }
  }

  return (
    <DropdownMenu open={open} onOpenChange={load}>
      <HoverCard content={disabledReason ?? `${branch}\n${details}`}>
        <DropdownMenuTrigger asChild disabled={Boolean(disabledReason)}>
          <button
            type="button"
            aria-label={`Branch ${branch}. Switch branch`}
            className="flex h-6 min-w-0 cursor-pointer items-center gap-1 rounded-full border border-border bg-muted/50 px-2 font-mono text-[0.7rem] transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-default disabled:hover:bg-muted/50 aria-expanded:bg-accent aria-expanded:text-foreground"
          >
            {switching ? (
              <LoaderCircle
                aria-hidden="true"
                className="size-3 shrink-0 animate-spin motion-reduce:animate-none"
              />
            ) : (
              <GitBranch aria-hidden="true" className="size-3 shrink-0" />
            )}
            <span className="max-w-16 translate-y-0.5 truncate @min-[16rem]:max-w-20 @2xl:max-w-40">
              {switching ?? branch}
            </span>
            <ChevronDown aria-hidden="true" className="size-3 shrink-0" />
          </button>
        </DropdownMenuTrigger>
      </HoverCard>
      <DropdownMenuContent className="w-72">
        <DropdownMenuLabel className="text-xs text-muted-foreground">
          Switch branch
        </DropdownMenuLabel>
        <Input
          ref={filterInput}
          aria-label="Filter branches"
          placeholder="Filter branches"
          className="mb-1 h-7"
          autoComplete="off"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onFilterKey}
        />
        <div ref={list} className="max-h-72 overflow-y-auto">
          {branches === undefined ? (
            <p className="px-2 py-1.5 text-xs text-muted-foreground">
              Loading branches…
            </p>
          ) : typeof branches === "string" ? (
            <p className="px-2 py-1.5 text-xs text-destructive">{branches}</p>
          ) : shown.length === 0 ? (
            <p className="px-2 py-1.5 text-xs text-muted-foreground">
              No matching branch.
            </p>
          ) : (
            shown.map((entry) => (
              <DropdownMenuItem
                key={entry.name}
                disabled={Boolean(entry.elsewhere) || Boolean(switching)}
                onSelect={() => {
                  if (!entry.current) choose(entry.name);
                }}
                className="font-mono text-xs"
              >
                <Check
                  aria-hidden="true"
                  className={`size-3.5 ${entry.current ? "text-primary" : "invisible"}`}
                />
                <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                {entry.elsewhere && (
                  <span className="shrink-0 font-sans text-[0.7rem] text-muted-foreground">
                    In another worktree
                  </span>
                )}
              </DropdownMenuItem>
            ))
          )}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
