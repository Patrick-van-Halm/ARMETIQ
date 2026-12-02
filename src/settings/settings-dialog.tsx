import { BookOpen, GitBranch, Globe, Info, Plug, Server } from "lucide-react";
import { useEffect, useState } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { McpSettings } from "../agent-tools/mcp-settings";
import { SkillSettings } from "../agent-tools/skill-settings";
import { Modal } from "../components/ui/modal";
import type { usePiWorkspace } from "../engine/use-pi-workspace";
import { WorktreeSettings } from "../worktree/worktree-settings";
import { AboutPanel } from "./about-panel";
import { ProviderSettings } from "./settings-page";
import { WebSearchSettings } from "./web-search-settings";

const tabs = [
  { id: "providers", label: "Providers", Icon: Plug },
  { id: "skills", label: "Skills", Icon: BookOpen },
  { id: "mcp", label: "MCP", Icon: Server },
  { id: "web", label: "Web search", Icon: Globe },
  { id: "worktrees", label: "Worktrees", Icon: GitBranch },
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
          className="w-27 shrink-0 self-stretch items-stretch group-data-vertical/tabs:h-auto justify-start gap-1 rounded-none border-r border-border bg-sidebar p-2 sm:w-36"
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
            ) : id === "skills" ? (
              open && tab === id && <SkillSettings />
            ) : id === "mcp" ? (
              open && <McpSettings />
            ) : id === "web" ? (
              open && tab === id && <WebSearchSettings />
            ) : id === "worktrees" ? (
              <WorktreeSettings />
            ) : (
              <AboutPanel active={open && tab === id} />
            )}
          </TabsContent>
        ))}
      </Tabs>
    </Modal>
  );
}
