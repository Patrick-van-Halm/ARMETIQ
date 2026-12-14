import { invoke } from "@tauri-apps/api/core";
import { ChevronDown, FileJson, Plus, Settings2, Zap } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ExtendingText } from "@/components/ui/extending-text";
import { HoverCard } from "@/components/ui/hover-card";
import type { StackMember } from "../engine/pi-events";
import type { RunConsoleTask } from "./console/console-task";
import { CustomActionDialog } from "./custom-action-dialog";
import {
  type ActionEntry,
  type ActionShortcuts,
  ManageFavorites,
  PinnedActions,
  QuickAction,
  readActionShortcuts,
  writeActionShortcuts,
} from "./custom-action-shortcuts";
import {
  type CustomAction,
  readCustomActions,
  writeCustomActions,
} from "./custom-actions";

type Scripts =
  | { kind: "loading" | "error"; cwd: string }
  | { kind: "loaded"; cwd: string; names: string[] | null };

export function WorkspaceActions({
  cwd,
  members,
  onChoose,
  project,
  onRunTask,
}: {
  cwd: string | undefined;
  members: StackMember[] | undefined;
  onChoose: (label: string) => void;
  project: string | undefined;
  onRunTask: RunConsoleTask;
}) {
  const [scripts, setScripts] = useState<Scripts>();
  const [saved, setSaved] = useState(() => ({
    project,
    actions: readCustomActions(project),
  }));
  if (saved.project !== project)
    setSaved({ project, actions: readCustomActions(project) });
  const actions = saved.actions;
  const [editorOpen, setEditorOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);

  function saveActions(next: CustomAction[]) {
    if (!project) return;
    writeCustomActions(project, next);
    setSaved({ project, actions: next });
    setEditorOpen(false);
  }
  const current = scripts && scripts.cwd === cwd ? scripts : undefined;
  const [storedShortcuts, setStoredShortcuts] = useState(() => ({
    cwd,
    ...readActionShortcuts(cwd),
  }));
  if (storedShortcuts.cwd !== cwd)
    setStoredShortcuts({ cwd, ...readActionShortcuts(cwd) });
  const { favorites, recent } = storedShortcuts;
  const customEntries: ActionEntry[] = project
    ? actions.map(({ id, name, executable, args }) => ({
        key: `action:${id}`,
        task: { kind: "command", name, executable, args },
      }))
    : [];
  const scriptEntries: ActionEntry[] =
    current?.kind === "loaded"
      ? (current.names ?? []).map((name) => ({
          key: `script:${name}`,
          task: { kind: "script", name },
        }))
      : [];
  const entries = [...customEntries, ...scriptEntries];

  function updateShortcuts(value: ActionShortcuts) {
    if (!cwd) return;
    writeActionShortcuts(cwd, value);
    setStoredShortcuts({ cwd, ...value });
  }

  function run(entry: ActionEntry) {
    if (!cwd) return;
    updateShortcuts({
      favorites,
      recent: [entry.key, ...recent.filter((key) => key !== entry.key)].slice(
        0,
        5,
      ),
    });
    onRunTask(cwd, entry.task);
  }

  function toggleFavorite(key: string) {
    updateShortcuts({
      favorites: favorites.includes(key)
        ? favorites.filter((item) => item !== key)
        : [...favorites, key],
      recent,
    });
  }

  function loadScripts(open: boolean, directory = cwd) {
    if (!open || !directory) return;
    const cwd = directory;
    const pending: Scripts = { kind: "loading", cwd };
    setScripts(pending);
    void invoke<string[] | null>("package_scripts", { cwd }).then(
      (names) => {
        setScripts((state) =>
          state === pending ? { kind: "loaded", cwd, names } : state,
        );
      },
      () => {
        setScripts((state) =>
          state === pending ? { kind: "error", cwd } : state,
        );
      },
    );
  }

  if (!cwd && !members) return null;
  return (
    <>
      <DropdownMenu onOpenChange={loadScripts}>
        <DropdownMenuTrigger asChild>
          <HoverCard content={"Actions"} align="end">
            <Button
              ref={trigger}
              size="sm"
              variant="ghost"
              aria-label="Actions"
              className="relative"
            >
              <Zap aria-hidden="true" />
              <span className="hidden @sm:inline">Actions</span>
              <ChevronDown aria-hidden="true" className="size-3" />
            </Button>
          </HoverCard>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          collisionPadding={8}
          className="w-60 max-w-[calc(100vw-1rem)]"
          onCloseAutoFocus={(event) => {
            if (editorOpen) event.preventDefault();
          }}
        >
          {!cwd && members && (
            <>
              <DropdownMenuLabel>Choose a repository</DropdownMenuLabel>
              {members.map(({ label, root, environment }) => (
                <DropdownMenuItem
                  key={label}
                  onSelect={(event) => {
                    event.preventDefault();
                    onChoose(label);
                    loadScripts(true, root);
                  }}
                >
                  <ExtendingText className="min-w-0">
                    {label} · {environment}
                  </ExtendingText>
                </DropdownMenuItem>
              ))}
            </>
          )}
          {cwd && (
            <PinnedActions
              entries={entries}
              shortcuts={storedShortcuts}
              onRun={run}
            />
          )}
          {cwd && project && (
            <>
              {actions.length > 0 && (
                <DropdownMenuLabel>Custom actions</DropdownMenuLabel>
              )}
              {customEntries.map((entry) => (
                <QuickAction key={entry.key} entry={entry} onRun={run} />
              ))}
              <DropdownMenuItem onSelect={() => setEditorOpen(true)}>
                {actions.length > 0 ? (
                  <Settings2 aria-hidden="true" />
                ) : (
                  <Plus aria-hidden="true" />
                )}
                {actions.length > 0 ? "Manage actions…" : "Add action…"}
              </DropdownMenuItem>
            </>
          )}
          {cwd &&
            current &&
            !(current.kind === "loaded" && current.names === null) && (
              <>
                {project && <DropdownMenuSeparator />}
                <DropdownMenuLabel className="flex items-center gap-1.5">
                  <FileJson aria-hidden="true" className="size-3.5" />
                  package.json scripts
                </DropdownMenuLabel>
                {current.kind === "loading" && (
                  <DropdownMenuLabel role="status">
                    Finding scripts…
                  </DropdownMenuLabel>
                )}
                {current.kind === "error" && (
                  <DropdownMenuLabel role="status">
                    Could not read package.json.
                  </DropdownMenuLabel>
                )}
                {current.kind === "loaded" && current.names?.length === 0 && (
                  <DropdownMenuLabel>No scripts defined.</DropdownMenuLabel>
                )}
                {scriptEntries.map((entry) => (
                  <QuickAction key={entry.key} entry={entry} onRun={run} />
                ))}
              </>
            )}
          {cwd && (
            <ManageFavorites
              entries={entries}
              favorites={favorites}
              onToggle={toggleFavorite}
            />
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {editorOpen && (
        <CustomActionDialog
          actions={actions}
          onSave={saveActions}
          onClose={() => setEditorOpen(false)}
          onRestoreFocus={() => trigger.current?.focus()}
        />
      )}
    </>
  );
}
