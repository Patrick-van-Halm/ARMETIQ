import {
  ArrowLeft,
  BookOpen,
  Bot,
  GitBranch,
  Globe,
  Info,
  ListChecks,
  PanelsTopLeft,
  Plug,
  Server,
  Shield,
} from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { McpSettings } from "../agent-tools/mcp-settings";
import { SkillSettings } from "../agent-tools/skill-settings";
import { BrowserAlwaysAllowSetting } from "../browser/browser-always-allow";
import { BrowserEmulationSettings } from "../browser/browser-emulation-settings";
import { Button } from "../components/ui/button";
import { Label } from "../components/ui/label";
import { Modal } from "../components/ui/modal";
import { Switch } from "../components/ui/switch";
import { SessionTimelines } from "../conversation/run-telemetry";
import type { CheckoutSessions } from "../engine/pi-events";
import {
  getTraceEnabled,
  setTraceEnabled,
  subscribeTrace,
} from "../engine/run-trace";
import type { usePiWorkspace } from "../engine/use-pi-workspace";
import { TodoSettings } from "../todos/todo-settings";
import { WorktreeSettings } from "../worktree/worktree-settings";
import { AboutPanel } from "./about-panel";
import { AgentSettings } from "./agents/agent-settings";
import {
  getConfirmOneOffClose,
  setConfirmOneOffClose,
} from "./desktop-preferences";
import { ProviderSettings } from "./settings-page";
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
  { id: "privacy", label: "Privacy", Icon: Shield },
  { id: "about", label: "About", Icon: Info },
] as const;

export type SettingsTab = (typeof tabs)[number]["id"];
type Tab = SettingsTab;

function PrivacySettings({
  checkouts,
}: {
  checkouts: readonly CheckoutSessions[];
}) {
  const enabled = useSyncExternalStore(subscribeTrace, getTraceEnabled);
  const [mode, setMode] = useState(false);
  const [clearFailed, setClearFailed] = useState(false);
  const [confirmClose, setConfirmClose] = useState(getConfirmOneOffClose);
  const showingTimelines = enabled && mode;
  const recordingSwitch = useRef<HTMLButtonElement>(null);
  const openButton = useRef<HTMLButtonElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const focusAfterNavigation = useRef(false);

  useEffect(() => {
    if (!focusAfterNavigation.current) return;
    focusAfterNavigation.current = false;
    (showingTimelines ? backButton : openButton).current?.focus();
  }, [showingTimelines]);

  function navigate(next: boolean) {
    focusAfterNavigation.current = true;
    setMode(next);
  }

  function changeRecording(next: boolean) {
    setClearFailed(false);
    void setTraceEnabled(next).catch(() => setClearFailed(true));
  }

  if (showingTimelines) {
    return (
      <section
        aria-labelledby="telemetry-timelines-heading"
        className="flex h-full flex-col"
      >
        <div className="mb-3 shrink-0 space-y-2 px-4">
          <Button
            ref={backButton}
            size="sm"
            variant="ghost"
            className="-ml-2"
            onClick={() => navigate(false)}
          >
            <ArrowLeft aria-hidden="true" />
            Back to privacy
          </Button>
          <h2
            id="telemetry-timelines-heading"
            className="text-sm font-semibold"
          >
            Telemetry timelines
          </h2>
          <p className="text-sm text-muted-foreground">
            Recent activity recorded on this device. Choose a session to see its
            timeline without opening the chat. Copy JSON exports only the events
            in this view.
          </p>
        </div>
        <SessionTimelines checkouts={checkouts} />
      </section>
    );
  }

  return (
    <div className="space-y-6">
      <BrowserAlwaysAllowSetting />
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <Label htmlFor="confirm-one-off-close">
            Confirm before closing one-off sessions
          </Label>
          <p
            id="confirm-one-off-close-help"
            className="mt-1 text-sm text-muted-foreground"
          >
            Closing discards the conversation. Shift-click Close to skip
            confirmation once.
          </p>
        </div>
        <Switch
          id="confirm-one-off-close"
          aria-describedby="confirm-one-off-close-help"
          checked={confirmClose}
          onCheckedChange={(checked) => {
            setConfirmClose(checked);
            setConfirmOneOffClose(checked);
          }}
        />
      </div>
      <section aria-labelledby="run-telemetry-heading">
        <h2 id="run-telemetry-heading" className="text-sm font-semibold">
          Run telemetry
        </h2>
        <div className="mt-3 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <Label htmlFor="record-run-telemetry">Record run telemetry</Label>
            <p
              id="run-telemetry-scope"
              className="mt-1 text-sm text-muted-foreground"
            >
              Store run and tool timings, model token usage, and failures on
              this device. No prompts, replies, or tool inputs or outputs are
              recorded.
            </p>
            <p
              id="run-telemetry-clear"
              className="mt-2 text-sm text-muted-foreground"
            >
              Turning this off deletes all collected run telemetry on this
              device.
            </p>
          </div>
          <Switch
            ref={recordingSwitch}
            id="record-run-telemetry"
            aria-describedby="run-telemetry-scope run-telemetry-clear"
            checked={enabled}
            onCheckedChange={changeRecording}
          />
        </div>
        {clearFailed && !enabled && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <p role="alert" className="text-sm text-destructive">
              Some run telemetry could not be deleted.
            </p>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                recordingSwitch.current?.focus();
                changeRecording(false);
              }}
            >
              Retry deletion
            </Button>
          </div>
        )}
        <div className="mt-4">
          <Button
            ref={openButton}
            disabled={!enabled}
            onClick={() => navigate(true)}
          >
            Open telemetry
          </Button>
        </div>
      </section>
    </div>
  );
}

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
      onClose={onClose}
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
          onClose();
        }
      }}
    >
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
              open && tab === id && <SkillSettings />
            ) : id === "mcp" ? (
              open && <McpSettings />
            ) : id === "web" ? (
              open && tab === id && <WebSearchSettings />
            ) : id === "browser" ? (
              open && <BrowserEmulationSettings />
            ) : id === "worktrees" ? (
              <WorktreeSettings />
            ) : id === "todos" ? (
              <TodoSettings />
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
