import { invoke } from "@tauri-apps/api/core";
import { ChevronDown, Minus, Plus } from "lucide-react";
import { Tabs } from "radix-ui";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { HoverCard } from "@/components/ui/hover-card";
import { RevealLabel } from "@/components/ui/reveal-label";
import { isSshFolder } from "@/display-path";
import { displayPath } from "../workspace-sidebar";
import { ConsoleTabItem } from "./console-tab-item";
import type { ConsoleRun, ConsoleTask } from "./console-task";
import { ConsoleTerminal } from "./console-terminal";
import { useConsoleZoom } from "./use-console-zoom";

const MAX_TABS = 16;

type ShellProfile = { id: string; label: string };

type ConsoleTab = {
  id: string;
  cwd: string;
  number: number;
  profile: string;
  task?: ConsoleTask;
  name?: string;
};

function zoomTarget(tab: ConsoleTab) {
  return tab.task ? `task:${tab.task.kind}` : `shell:${tab.profile}`;
}

/** WSL and SSH folders always open a shell on that machine. */
function remoteShell(cwd: string | undefined) {
  if (isSshFolder(cwd)) return "SSH";
  if (/^\\\\(\?\\UNC\\)?(wsl\.localhost|wsl\$)\\/i.test(cwd ?? ""))
    return "WSL";
  return null;
}

function makeTab(cwd: string, number: number, profile = "default"): ConsoleTab {
  return { id: crypto.randomUUID(), cwd, number, profile };
}

export default function ConsolePane({
  cwd,
  onHide,
  run,
}: {
  cwd: string | undefined;
  onHide: () => void;
  run: ConsoleRun | undefined;
}) {
  const [tabs, setTabs] = useState<ConsoleTab[]>(() => {
    if (run) return [{ ...run, number: 1, profile: "default" }];
    return cwd ? [makeTab(cwd, 1)] : [];
  });
  const [selected, setSelected] = useState(tabs[0]?.id ?? "");
  const [handledRun, setHandledRun] = useState(run);
  const [limitReached, setLimitReached] = useState(false);
  const [nextNumber, setNextNumber] = useState(tabs.length + 1);
  if (handledRun !== run) {
    setHandledRun(run);
    if (run && tabs.length < MAX_TABS) {
      setTabs([...tabs, { ...run, number: nextNumber, profile: "default" }]);
      setNextNumber(nextNumber + 1);
      setSelected(run.id);
    } else if (run) {
      setLimitReached(true);
    }
  }
  const list = useRef<HTMLDivElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const active = tabs.find((tab) => tab.id === selected);
  const { pane, fontSizeFor, zoomPercent, onZoomKey, resetZoom } =
    useConsoleZoom(active && zoomTarget(active));
  const canAddTab = Boolean(cwd) && tabs.length < MAX_TABS;
  const [profiles, setProfiles] = useState<ShellProfile[]>();
  const [profileError, setProfileError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void invoke<ShellProfile[]>("terminal_profiles").then(
      (available) => {
        if (!cancelled) setProfiles(available);
      },
      () => {
        if (!cancelled) setProfileError(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  function selectTab(id: string) {
    setSelected(id);
    requestAnimationFrame(() => {
      const trigger = list.current?.querySelector<HTMLButtonElement>(
        `[data-console-tab="${id}"]`,
      );
      trigger?.focus();
      trigger?.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
  }

  function addTab(profile?: string) {
    if (!cwd || !canAddTab) return;
    const tab = makeTab(cwd, nextNumber, profile);
    setNextNumber(nextNumber + 1);
    setTabs([...tabs, tab]);
    selectTab(tab.id);
  }

  function renameTab(id: string, name: string) {
    setTabs((current) =>
      current.map((tab) => (tab.id === id ? { ...tab, name } : tab)),
    );
  }

  function closeTab(id: string) {
    const index = tabs.findIndex((tab) => tab.id === id);
    if (index < 0) return;
    setTabs(tabs.filter((tab) => tab.id !== id));
    setLimitReached(false);
    if (id !== selected) {
      selectTab(selected);
      return;
    }
    const neighbor = tabs[index + 1] ?? tabs[index - 1];
    if (neighbor) {
      selectTab(neighbor.id);
    } else {
      setSelected("");
      requestAnimationFrame(() => addButton.current?.focus());
    }
  }

  return (
    <section
      ref={pane}
      aria-label="Workspace terminal"
      onKeyDownCapture={onZoomKey}
      className="h-full border-t border-border bg-sidebar"
    >
      <Tabs.Root
        value={selected}
        onValueChange={setSelected}
        className="flex h-full flex-col"
      >
        <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border bg-card px-2">
          <Tabs.List
            ref={list}
            aria-label="Terminal tabs"
            className="flex h-full min-w-0 items-stretch overflow-x-auto"
          >
            {tabs.map((tab) => {
              const title =
                tab.task?.kind === "script"
                  ? `npm run ${tab.task.name}`
                  : tab.task?.name;
              return (
                <ConsoleTabItem
                  key={tab.id}
                  id={tab.id}
                  directory={displayPath(tab.cwd)}
                  label={
                    tab.name ??
                    title ??
                    `${remoteShell(tab.cwd) ?? profiles?.find(({ id }) => id === tab.profile)?.label ?? "Terminal"} ${tab.number}`
                  }
                  active={tab.id === selected}
                  onRename={(name) => renameTab(tab.id, name)}
                  onClose={() => closeTab(tab.id)}
                />
              );
            })}
          </Tabs.List>
          <div className="flex shrink-0 items-center">
            <Button
              ref={addButton}
              size="icon-xs"
              variant="ghost"
              disabled={!canAddTab}
              aria-label="New terminal tab"
              onClick={() => addTab()}
              className="group/reveal relative hover:z-10 focus-visible:z-10"
            >
              <RevealLabel className="pr-9">
                {remoteShell(cwd)
                  ? `New ${remoteShell(cwd)} terminal tab`
                  : "New terminal tab with the default shell"}
              </RevealLabel>
              <Plus aria-hidden="true" className="relative" />
            </Button>
            {!remoteShell(cwd) && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    disabled={!canAddTab}
                    aria-label="Choose a shell"
                    className="group/reveal relative hover:z-10 focus-visible:z-10"
                  >
                    <RevealLabel className="pr-9">
                      Choose a shell for a new tab
                    </RevealLabel>
                    <ChevronDown aria-hidden="true" className="relative" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  side="top"
                  align="end"
                  className="min-w-44"
                >
                  {profiles?.map((profile) => (
                    <DropdownMenuItem
                      key={profile.id}
                      onSelect={() => addTab(profile.id)}
                    >
                      {profile.label}
                    </DropdownMenuItem>
                  ))}
                  {!profiles?.length && (
                    <p
                      role="status"
                      className="px-2 py-1.5 text-xs text-muted-foreground"
                    >
                      {profileError
                        ? "Could not load shells."
                        : profiles
                          ? "No shells detected."
                          : "Finding shells…"}
                    </p>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
          <div className="flex-1" />
          {active && (
            <HoverCard
              content="Terminal zoom: Ctrl++ / Ctrl+- or Ctrl+scroll. Click or press Ctrl+0 to reset."
              side="top"
              align="end"
            >
              <Button
                size="xs"
                variant="ghost"
                className="font-mono tabular-nums text-muted-foreground"
                aria-label="Reset terminal zoom"
                aria-keyshortcuts="Control+0"
                onClick={resetZoom}
              >
                {zoomPercent}%
              </Button>
            </HoverCard>
          )}
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Hide terminal"
            aria-keyshortcuts="Control+`"
            onClick={onHide}
            className="group/reveal relative hover:z-10 focus-visible:z-10"
          >
            <RevealLabel className="pr-9">
              Hide terminal{" "}
              <span className="font-normal text-muted-foreground">Ctrl+`</span>
            </RevealLabel>
            <Minus aria-hidden="true" className="relative" />
          </Button>
        </div>
        {limitReached && (
          <p role="status" className="px-3 py-1 text-xs text-muted-foreground">
            Close a terminal tab before running another action.
          </p>
        )}
        {tabs.map((tab) => (
          <Tabs.Content
            key={tab.id}
            value={tab.id}
            forceMount
            className="flex min-h-0 flex-1 flex-col pt-1.5 pl-2 data-[state=inactive]:hidden"
          >
            <ConsoleTerminal
              id={tab.id}
              cwd={tab.cwd}
              profile={tab.profile}
              task={tab.task}
              fontSize={fontSizeFor(zoomTarget(tab))}
            />
          </Tabs.Content>
        ))}
        {!tabs.length && (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 p-2 text-sm text-muted-foreground">
            <p>
              {cwd
                ? "No open terminal tabs."
                : "Open a folder to start a terminal."}
            </p>
            {cwd && (
              <Button size="sm" variant="outline" onClick={() => addTab()}>
                <Plus aria-hidden="true" /> New terminal
              </Button>
            )}
          </div>
        )}
      </Tabs.Root>
    </section>
  );
}
