import { invoke } from "@tauri-apps/api/core";
import { Minus, Plus } from "lucide-react";
import { Tabs } from "radix-ui";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { HoverCard } from "@/components/ui/hover-card";
import { remoteFolder } from "@/display-path";
import {
  type Confirmation,
  ConsoleConfirmDialog,
} from "./console-confirm-dialog";
import {
  type ConsoleTab,
  isLive,
  MAX_TABS,
  readConsoleLayout,
  type TerminalStatus,
  terminalDirectory,
  writeConsoleLayout,
} from "./console-layout";
import { ConsoleNewTab, type ShellProfile } from "./console-new-tab";
import { ConsoleTabItem } from "./console-tab-item";
import type { ConsoleRun, ConsoleTask } from "./console-task";
import { ConsoleTerminal } from "./console-terminal";
import { useConsoleZoom } from "./use-console-zoom";

function zoomTarget(tab: ConsoleTab) {
  return tab.task ? `task:${tab.task.kind}` : `shell:${tab.profile}`;
}

/** WSL and SSH folders always open a shell on that machine. */
function remoteShell(cwd: string | undefined) {
  return cwd ? remoteFolder(cwd)?.kind.toUpperCase() : undefined;
}

function makeTab(
  cwd: string,
  number: number,
  profile = "default",
  task?: ConsoleTask,
): ConsoleTab {
  return {
    id: crypto.randomUUID(),
    cwd,
    number,
    profile,
    ...(task ? { task } : {}),
    ...newSession(),
  };
}

function newSession() {
  return {
    session: crypto.randomUUID(),
    status: "starting" as const,
    unread: false,
  };
}

function publishTerminalCount(root: string, count: number) {
  window.dispatchEvent(
    new CustomEvent("armetiq:terminal-count", { detail: { root, count } }),
  );
}

export default function ConsolePane({
  cwd,
  onHide,
  run,
  visible = true,
}: {
  cwd: string | undefined;
  onHide: () => void;
  run: ConsoleRun | undefined;
  visible?: boolean;
}) {
  const [layout] = useState(() => {
    const saved = cwd ? readConsoleLayout(cwd) : undefined;
    return saved ?? { tabs: cwd && !run ? [makeTab(cwd, 1)] : [], selected: 0 };
  });
  const [tabs, setTabs] = useState(layout.tabs);
  const [selected, setSelected] = useState(
    tabs[layout.selected]?.id ?? tabs[0]?.id ?? "",
  );
  const [handledRun, setHandledRun] = useState<ConsoleRun>();
  const [limitReached, setLimitReached] = useState(false);
  const [nextNumber, setNextNumber] = useState(
    () => Math.max(0, ...layout.tabs.map((tab) => tab.number)) + 1,
  );
  if (handledRun !== run) {
    setHandledRun(run);
    if (run && tabs.length < MAX_TABS) {
      setTabs([
        ...tabs,
        { ...makeTab(run.cwd, nextNumber, "default", run.task), id: run.id },
      ]);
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
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState("");
  const liveCount = tabs.filter((tab) => isLive(tab.status)).length;

  useEffect(() => {
    if (cwd) writeConsoleLayout(cwd, tabs, selected);
  }, [cwd, tabs, selected]);

  useEffect(() => {
    if (cwd) publishTerminalCount(cwd, liveCount);
  }, [cwd, liveCount]);

  useEffect(
    () => () => {
      if (cwd) publishTerminalCount(cwd, 0);
    },
    [cwd],
  );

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

  function markSelected(id: string) {
    setSelected(id);
    setTabs((current) =>
      current.map((tab) =>
        tab.id === id && tab.unread ? { ...tab, unread: false } : tab,
      ),
    );
  }

  function selectTab(id: string) {
    markSelected(id);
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
    setTabs((current) => current.filter((tab) => tab.id !== id));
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

  function updateStatus(
    tabId: string,
    session: string,
    status: TerminalStatus,
  ) {
    const unread =
      (status === "failed" || status === "finished") &&
      (!visible || selected !== tabId);
    setTabs((current) =>
      current.map((tab) =>
        tab.id === tabId && tab.session === session
          ? { ...tab, status, unread }
          : tab,
      ),
    );
  }

  function replay(tab: ConsoleTab) {
    setTabs((current) =>
      current.map((item) =>
        item.id === tab.id ? { ...item, ...newSession() } : item,
      ),
    );
  }

  function request(tab: ConsoleTab, operation: Confirmation["operation"]) {
    setProblem("");
    if (isLive(tab.status)) setConfirmation({ tab, operation });
    else if (operation === "close") closeTab(tab.id);
    else replay(tab);
  }

  async function confirm() {
    if (!confirmation || pending) return;
    const { tab, operation } = confirmation;
    if (operation === "close") {
      closeTab(tab.id);
      setConfirmation(undefined);
      return;
    }
    setPending(true);
    try {
      await invoke("terminal_close", { id: tab.session });
      replay(tab);
      setConfirmation(undefined);
    } catch (error) {
      setProblem(`Could not restart terminal: ${String(error)}`);
    } finally {
      setPending(false);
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
        onValueChange={markSelected}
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
                  directory={terminalDirectory(tab.cwd, tab.profile)}
                  status={tab.status}
                  unread={Boolean(tab.unread)}
                  label={
                    tab.name ??
                    title ??
                    `${remoteShell(tab.cwd) ?? profiles?.find(({ id }) => id === tab.profile)?.label ?? "Terminal"} ${tab.number}`
                  }
                  active={tab.id === selected}
                  onRename={(name) => renameTab(tab.id, name)}
                  onClose={() => request(tab, "close")}
                />
              );
            })}
          </Tabs.List>
          <ConsoleNewTab
            addButton={addButton}
            canAddTab={canAddTab}
            remote={remoteShell(cwd)}
            profiles={profiles}
            profileError={profileError}
            onAdd={addTab}
          />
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
          <HoverCard
            content={
              <>
                Hide terminal{" "}
                <span className="font-normal text-muted-foreground">
                  Ctrl+`
                </span>
              </>
            }
            align="end"
          >
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Hide terminal"
              aria-keyshortcuts="Control+`"
              onClick={onHide}
              className="relative"
            >
              <Minus aria-hidden="true" />
            </Button>
          </HoverCard>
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
              key={tab.session ?? tab.id}
              id={tab.session}
              status={tab.status}
              onReplay={() => request(tab, "restart")}
              onStatus={(session, status) =>
                updateStatus(tab.id, session, status)
              }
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
      {confirmation && (
        <ConsoleConfirmDialog
          confirmation={confirmation}
          pending={pending}
          problem={problem}
          onCancel={() => setConfirmation(undefined)}
          onConfirm={() => void confirm()}
        />
      )}
    </section>
  );
}
