import { invoke } from "@tauri-apps/api/core";
import {
  ChevronDown,
  FileJson,
  Plus,
  Settings2,
  Terminal,
  Zap,
} from "lucide-react";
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
import { RevealLabel } from "@/components/ui/reveal-label";
import type { RunConsoleTask } from "./console/console-task";
import { CustomActionDialog } from "./custom-action-dialog";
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
  project,
  onRunTask,
}: {
  cwd: string | undefined;
  project: string | undefined;
  onRunTask: RunConsoleTask;
}) {
  const [scripts, setScripts] = useState<Scripts>();
  const [actions, setActions] = useState(() => readCustomActions(project));
  const [editorOpen, setEditorOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);

  function saveActions(next: CustomAction[]) {
    if (!project) return;
    writeCustomActions(project, next);
    setActions(next);
    setEditorOpen(false);
  }
  const current = scripts && scripts.cwd === cwd ? scripts : undefined;

  function loadScripts(open: boolean) {
    if (!open || !cwd) return;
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

  if (!cwd) return null;
  return (
    <>
      <DropdownMenu onOpenChange={loadScripts}>
        <DropdownMenuTrigger asChild>
          <Button
            ref={trigger}
            size="sm"
            variant="ghost"
            aria-label="Actions"
            className="group/reveal relative hover:z-10 focus-visible:z-10"
          >
            <RevealLabel className="pr-9 @sm:hidden">Actions</RevealLabel>
            <Zap aria-hidden="true" className="relative" />
            <span className="hidden @sm:inline">Actions</span>
            <ChevronDown aria-hidden="true" className="relative size-3" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          collisionPadding={8}
          className="w-60 max-w-[calc(100vw-1rem)]"
          onCloseAutoFocus={(event) => {
            if (editorOpen) event.preventDefault();
          }}
        >
          {project && (
            <>
              {actions.length > 0 && (
                <DropdownMenuLabel>Custom actions</DropdownMenuLabel>
              )}
              {actions.map(({ id, name, executable, args }) => (
                <DropdownMenuItem
                  key={id}
                  onSelect={() =>
                    onRunTask(cwd, { kind: "command", name, executable, args })
                  }
                >
                  <Terminal aria-hidden="true" />
                  <ExtendingText className="min-w-0">{name}</ExtendingText>
                </DropdownMenuItem>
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
          {current &&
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
                {current.kind === "loaded" &&
                  current.names?.map((name) => (
                    <DropdownMenuItem
                      key={name}
                      onSelect={() => onRunTask(cwd, { kind: "script", name })}
                    >
                      <ExtendingText className="min-w-0 font-mono">
                        {name}
                      </ExtendingText>
                    </DropdownMenuItem>
                  ))}
              </>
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
