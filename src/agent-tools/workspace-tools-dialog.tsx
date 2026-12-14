import { BookOpen, Server, Settings } from "lucide-react";
import { useState } from "react";
import { OptionSelect } from "@/components/option-select";
import { HoverCard } from "@/components/ui/hover-card";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "../components/ui/button";
import { Modal } from "../components/ui/modal";
import { displayPath } from "../display-path";
import { McpServerList } from "./mcp-server-list";
import { McpRestartNote } from "./mcp-settings";
import { ResourceDiscovery } from "./resource-discovery";
import { restartNote, SkillLoadError, SkillRows } from "./skill-settings";
import { useMcpConfig } from "./use-mcp-config";
import { useSkillSettings } from "./use-skill-settings";

export type WorkspaceToolsTab = "skills" | "mcp";

const tabs = [
  { id: "skills", label: "Skills", Icon: BookOpen },
  { id: "mcp", label: "MCP servers", Icon: Server },
] as const;

function SectionHeading({ title, help }: { title: string; help: string }) {
  return (
    <div>
      <h3 className="text-sm font-semibold">{title}</h3>
      <p className="text-sm text-muted-foreground">{help}</p>
    </div>
  );
}

function WorkspaceSkills({ stack }: { stack: boolean }) {
  const skills = useSkillSettings();
  const { data, busy } = skills;
  const [scope, setScope] = useState("");
  const current = data?.scopes.filter((item) => item.current) ?? [];
  const selected = current.find((item) => item.id === scope) ?? current[0];
  return (
    <div className="space-y-5">
      <ResourceDiscovery scope="skills" stack={stack} />
      <section className="space-y-3 border-t border-border pt-4">
        <SectionHeading
          title="Overrides for this workspace"
          help={
            stack
              ? "Defaults follow the standalone repository override, then the global setting."
              : "Turn global skills on or off here only. Default follows your global setting."
          }
        />
        <SkillLoadError skills={skills} />
        {!data ? (
          !skills.error && (
            <p role="status" className="text-sm text-muted-foreground">
              Loading skills…
            </p>
          )
        ) : !selected ? (
          <p className="text-sm text-muted-foreground">
            Skills can’t be customized for this workspace yet.
          </p>
        ) : (
          <>
            {current.length > 1 && (
              <div className="flex min-w-0 flex-col items-start gap-1.5">
                <Label htmlFor="workspace-tools-scope">Repository</Label>
                <OptionSelect
                  id="workspace-tools-scope"
                  disabled={busy}
                  value={selected.id}
                  options={current.map(({ id, label }) => ({
                    value: id,
                    label: displayPath(
                      label.split(" · ").slice(1).join(" · ") || label,
                    ),
                  }))}
                  onValueChange={setScope}
                />
              </div>
            )}
            {stack && (
              <div className="space-y-1">
                <Label htmlFor="stack-project-skills">Repository skills</Label>
                <p className="text-xs text-muted-foreground">
                  Only allow skills from repositories you trust. This does not
                  allow project settings, extensions, or MCP servers.
                </p>
                <OptionSelect
                  id="stack-project-skills"
                  disabled={busy}
                  value={String(data.project_skills.includes(selected.id))}
                  options={[
                    { value: "false", label: "Don’t load" },
                    { value: "true", label: "Allow for this repository" },
                  ]}
                  onValueChange={(value) =>
                    void skills.update({
                      action: "projectSkills",
                      scope: selected.id,
                      allowed: value === "true",
                    })
                  }
                />
              </div>
            )}
            <SkillRows
              skills={data.skills}
              status={({ path, enabled }) => {
                const override = data.overrides[selected.id]?.[path];
                if (override !== undefined)
                  return `${override ? "On" : "Off"} for new sessions · overridden here`;
                const inherited = selected.inherits
                  ? data.overrides[selected.inherits]?.[path]
                  : undefined;
                if (inherited !== undefined)
                  return `${inherited ? "On" : "Off"} for new sessions · inherited from standalone repository`;
                return `${enabled ? "On" : "Off"} for new sessions · global default`;
              }}
              empty="No global skills yet. Add a skill folder with Manage global."
              control={({ path, name, enabled }) => {
                const override = data.overrides[selected.id]?.[path];
                const inherited = selected.inherits
                  ? (data.overrides[selected.inherits]?.[path] ?? enabled)
                  : enabled;
                return (
                  <OptionSelect
                    label={`${name} in this workspace`}
                    size="sm"
                    className="w-36"
                    disabled={busy}
                    value={
                      override === undefined ? "inherit" : String(override)
                    }
                    options={[
                      {
                        value: "inherit",
                        label: `Default (${inherited ? "on" : "off"})`,
                      },
                      { value: "true", label: "On" },
                      { value: "false", label: "Off" },
                    ]}
                    onValueChange={(value) =>
                      void skills.update({
                        action: "toggle",
                        path,
                        scope: selected.id,
                        enabled: value === "inherit" ? null : value === "true",
                      })
                    }
                  />
                );
              }}
            />
            <p role="status" className="text-xs text-muted-foreground">
              {skills.saved ? "Saved. " : ""}
              {restartNote}
            </p>
          </>
        )}
      </section>
    </div>
  );
}

function WorkspaceMcp({ stack }: { stack: boolean }) {
  const mcp = useMcpConfig();
  return (
    <div className="space-y-5">
      {stack && (
        <p className="text-sm text-muted-foreground">
          Direct tools and repo workers use shared servers and servers approved
          for that checkout. The coordinator connects to none. Changes apply to
          new stack sessions.
        </p>
      )}
      <ResourceDiscovery scope="workspace" />
      <section className="space-y-3 border-t border-border pt-4">
        <SectionHeading
          title="Servers"
          help="Shared by every workspace, so turning one off here turns it off everywhere."
        />
        {mcp.error && (
          <p role="alert" className="text-sm text-destructive">
            {mcp.error}
          </p>
        )}
        {!mcp.loaded ? (
          !mcp.error && (
            <p role="status" className="text-sm text-muted-foreground">
              Loading MCP servers…
            </p>
          )
        ) : mcp.parsed ? (
          <>
            <McpServerList
              mcp={mcp}
              empty="No MCP servers yet. Add one with Manage global."
            />
            <McpRestartNote saved={mcp.saved} />
          </>
        ) : (
          <p className="text-sm text-muted-foreground">
            The MCP configuration has a JSON error. Fix it with Manage global.
          </p>
        )}
      </section>
    </div>
  );
}

export function WorkspaceToolsDialog({
  tab,
  workspaceName,
  stack,
  onTabChange,
  onClose,
  onOpenSettings,
}: {
  tab: WorkspaceToolsTab;
  workspaceName: string;
  stack: boolean;
  onTabChange: (tab: WorkspaceToolsTab) => void;
  onClose: () => void;
  onOpenSettings: (tab: WorkspaceToolsTab) => void;
}) {
  return (
    <Modal
      open
      title={`${workspaceName} · Skills and MCP`}
      onClose={onClose}
      initialFocus='[aria-selected="true"]'
      className="h-[min(36rem,calc(100dvh-2rem))] w-[min(40rem,calc(100vw-2rem))]"
    >
      <Tabs
        value={tab}
        onValueChange={(value) => {
          const next = tabs.find(({ id }) => id === value);
          if (next) onTabChange(next.id);
        }}
        className="min-h-0 flex-1 gap-0"
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 pt-2 pb-1">
          <TabsList aria-label="Workspace tools" variant="line">
            {tabs.map(({ id, label, Icon }) => (
              <TabsTrigger key={id} value={id}>
                <Icon aria-hidden="true" /> {label}
              </TabsTrigger>
            ))}
          </TabsList>
          <HoverCard
            content={`Open global ${tab === "skills" ? "skill" : "MCP"} settings`}
            align="end"
          >
            <Button
              variant="ghost"
              size="sm"
              className="ml-auto"
              onClick={() => onOpenSettings(tab)}
            >
              <Settings aria-hidden="true" /> Manage global
            </Button>
          </HoverCard>
        </div>
        <TabsContent value={tab} className="min-h-0 overflow-auto p-4 sm:p-5">
          {tab === "skills" ? (
            <WorkspaceSkills key="skills" stack={stack} />
          ) : (
            <WorkspaceMcp key="mcp" stack={stack} />
          )}
        </TabsContent>
      </Tabs>
    </Modal>
  );
}
