import {
  BookOpen,
  Bot,
  GitBranch,
  Globe,
  Info,
  ListChecks,
  Monitor,
  PanelsTopLeft,
  Plug,
  Server,
  Shield,
} from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { McpSettings } from "../agent-tools/mcp-settings";
import { SkillSettings } from "../agent-tools/skill-settings";
import { BrowserEmulationSettings } from "../browser/browser-emulation-settings";
import { Button } from "../components/ui/button";
import { InlineError } from "../components/ui/inline-error";
import { Modal } from "../components/ui/modal";
import { DesktopPreferencesPanel } from "../desktop/command-dialog";
import { canChangeSession } from "../engine/pi-workspace-state";
import type { usePiWorkspace } from "../engine/use-pi-workspace";
import { TodoSettings } from "../todos/todo-settings";
import { WorktreeSettings } from "../worktree/worktree-settings";
import { AboutPanel } from "./about-panel";
import { AgentSettings } from "./agents/agent-settings";
import {
  hasUnsavedDesktopPreferences,
  retryDesktopPreferences,
  subscribeDesktopPreferences,
} from "./desktop-preferences";
import { PrivacySettings } from "./privacy-settings";
import { ProviderSettings } from "./settings-page";
import { SettingsSearch } from "./settings-search";
import { WebSearchSettings } from "./web-search-settings";

const tabs = [
  { id: "providers", label: "Providers", Icon: Plug },
  { id: "agents", label: "Agents", Icon: Bot },
  { id: "skills", label: "Skills", Icon: BookOpen },
  { id: "mcp", label: "MCP", Icon: Server },
  { id: "web", label: "Web search", Icon: Globe },
  { id: "browser", label: "Browser", Icon: PanelsTopLeft },
  { id: "worktrees", label: "Worktrees", Icon: GitBranch },
  { id: "todos", label: "Todos", Icon: ListChecks },
  { id: "desktop", label: "Desktop", Icon: Monitor },
  { id: "privacy", label: "Privacy", Icon: Shield },
  { id: "about", label: "About", Icon: Info },
] as const;

export type SettingsTab = (typeof tabs)[number]["id"];
type Tab = SettingsTab;

export function SettingsDialog({
  pi,
  open,
  initialTab,
  onClose,
}: {
  pi: ReturnType<typeof usePiWorkspace>;
  open: boolean;
  initialTab?: Tab | undefined;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<Tab>("providers");
  const [mcpDirty, setMcpDirty] = useState(false);
  const [discardPrompt, setDiscardPrompt] = useState(false);
  const unsaved = useSyncExternalStore(
    subscribeDesktopPreferences,
    hasUnsavedDesktopPreferences,
  );
  const canRestart = Boolean(
    pi.state.workspace &&
      pi.state.session &&
      !pi.state.session.setup &&
      !pi.state.run &&
      !pi.state.dialogs.length &&
      canChangeSession(pi.state),
  );
  function selectSettings(next: Tab, target?: string) {
    setTab(next);
    requestAnimationFrame(() => {
      (
        (target ? document.getElementById(target) : null) ??
        document.querySelector<HTMLElement>(`[data-settings-tab="${next}"]`)
      )?.focus();
    });
  }
  function closeSettings() {
    if (mcpDirty) {
      setDiscardPrompt(true);
      return;
    }
    setDiscardPrompt(false);
    onClose();
  }
  function restartSession() {
    if (!canRestart || mcpDirty) return;
    onClose();
    window.dispatchEvent(new Event("armetiq:restart-session"));
  }
  useEffect(() => {
    if (!open || !initialTab) return;
    // aislop-ignore-next-line react/set-state-in-effect -- opens on the requested tab each time the dialog opens
    setTab(initialTab);
    requestAnimationFrame(() =>
      document
        .querySelector<HTMLElement>(`[data-settings-tab="${initialTab}"]`)
        ?.focus(),
    );
  }, [open, initialTab]);

  return (
    <Modal
      id="settings-dialog"
      title="Settings"
      open={open}
      onClose={closeSettings}
      initialFocus={'[aria-selected="true"]'}
      className="h-[min(38rem,calc(100dvh-2rem))] w-[min(54rem,calc(100vw-2rem))]"
      onKeyDown={(event) => {
        if (
          (event.ctrlKey || event.metaKey) &&
          !event.altKey &&
          !event.shiftKey &&
          event.key === ","
        ) {
          event.preventDefault();
          event.stopPropagation();
          closeSettings();
        }
      }}
    >
      {open && <SettingsSearch onSelect={selectSettings} />}
      {unsaved && (
        <div className="px-3 py-2">
          <InlineError
            message="Some preferences couldn’t be saved. They may reset when ARMETIQ closes."
            action={{ label: "Retry save", onClick: retryDesktopPreferences }}
          />
        </div>
      )}
      {discardPrompt && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 border-b border-border p-3 text-sm"
        >
          <p className="mr-auto">Close and discard your unsaved MCP edits?</p>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setDiscardPrompt(false);
              selectSettings("mcp");
            }}
          >
            Keep editing
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setDiscardPrompt(false);
              setMcpDirty(false);
              onClose();
            }}
          >
            Discard and close
          </Button>
        </div>
      )}
      <Tabs
        orientation="vertical"
        value={tab}
        onValueChange={(value) => {
          const next = tabs.find(({ id }) => id === value);
          if (next) setTab(next.id);
        }}
        className="min-h-0 flex-1 gap-0"
      >
        <TabsList
          aria-label="Settings sections"
          variant="line"
          className="w-27 shrink-0 self-stretch items-stretch group-data-vertical/tabs:h-auto justify-start gap-1 overflow-y-auto rounded-none border-r border-border bg-sidebar p-2 sm:w-36"
        >
          {tabs.map(({ id, label, Icon }) => (
            <TabsTrigger
              key={id}
              value={id}
              data-settings-tab={id}
              className={`h-auto flex-none justify-start px-2 py-2 font-normal hover:bg-accent/60 data-active:bg-accent ${id === "about" ? "mt-auto" : ""}`}
            >
              <Icon aria-hidden="true" /> {label}
            </TabsTrigger>
          ))}
        </TabsList>
        {tabs.map(({ id }) => (
          <TabsContent
            key={id}
            value={id}
            // Panels stay mounted so unsaved edits survive switching sections.
            forceMount
            className="min-w-0 overflow-auto p-4 focus-visible:-outline-offset-2 data-[state=inactive]:hidden sm:p-6"
          >
            {id === "providers" ? (
              <ProviderSettings pi={pi} active={open && tab === id} />
            ) : id === "agents" ? (
              <AgentSettings
                pi={pi}
                active={open && tab === id}
                openProviders={() => {
                  setTab("providers");
                  requestAnimationFrame(() =>
                    document
                      .querySelector<HTMLElement>(
                        '[data-settings-tab="providers"]',
                      )
                      ?.focus(),
                  );
                }}
              />
            ) : id === "skills" ? (
              open &&
              tab === id && (
                <SkillSettings
                  restartSession={canRestart ? restartSession : undefined}
                />
              )
            ) : id === "mcp" ? (
              open && (
                <McpSettings
                  onDirtyChange={setMcpDirty}
                  restartSession={
                    canRestart && !mcpDirty ? restartSession : undefined
                  }
                  canCheck={Boolean(
                    pi.state.session?.connected &&
                      !pi.state.session.setup &&
                      !pi.state.workspace?.stackName &&
                      canChangeSession(pi.state),
                  )}
                />
              )
            ) : id === "web" ? (
              open && tab === id && <WebSearchSettings />
            ) : id === "browser" ? (
              open && <BrowserEmulationSettings />
            ) : id === "worktrees" ? (
              <div className="space-y-3">
                <p className="text-sm text-muted-foreground">
                  A worktree gives you a separate checkout and branch, so you
                  can switch tasks without moving changes in your main folder.
                </p>
                <WorktreeSettings workspace={pi.state.workspace} />
              </div>
            ) : id === "todos" ? (
              <TodoSettings />
            ) : id === "desktop" ? (
              open && tab === id && <DesktopPreferencesPanel />
            ) : id === "privacy" ? (
              open &&
              tab === id && <PrivacySettings checkouts={pi.state.checkouts} />
            ) : (
              <AboutPanel active={open && tab === id} />
            )}
          </TabsContent>
        ))}
      </Tabs>
    </Modal>
  );
}
