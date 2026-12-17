import { ChevronRight, Search } from "lucide-react";
import { ExtendingText } from "@/components/ui/extending-text";
import { HoverCard } from "@/components/ui/hover-card";
import { Button } from "./components/ui/button";
import { displayPath } from "./display-path";
import type { Model } from "./engine/pi-workspace-state";
import { BranchMenu } from "./workspace/branch-menu";
import type { RunConsoleTask } from "./workspace/console/console-task";
import { StackOverview } from "./workspace/stack/stack-overview";
import { WorkspaceActions } from "./workspace/workspace-actions";
import { folderName } from "./workspace/workspace-sidebar";

export function AppHeader({
  title,
  state,
  onCommands,
  onDraftStackRetry,
  onRunTask,
  stackMember,
  onStackMemberChange,
  commandRoot,
  refresh,
}: {
  title: string;
  state: Model;
  onCommands: () => void;
  onDraftStackRetry?: (text: string) => void;
  onRunTask: RunConsoleTask;
  stackMember: string | null;
  commandRoot: string | undefined;
  refresh: number;
  onStackMemberChange: (member: string | null) => void;
}) {
  const { workspace } = state;
  const project = workspace?.stackName ?? folderName(workspace?.mainRoot ?? "");
  const branch = workspace?.branch ?? "no branch";
  const checkoutPath = displayPath(workspace?.root ?? "");
  const selectedPath = displayPath(workspace?.selectedPath ?? "");
  const checkoutDetails =
    selectedPath === checkoutPath
      ? checkoutPath
      : `${checkoutPath}\nSelected folder: ${selectedPath}`;
  return (
    <header className="@container flex h-12 shrink-0 items-center gap-1 border-b border-border px-2 md:gap-3 md:px-4">
      {workspace?.stackName && (
        <StackOverview
          key={`stack:${workspace.root}`}
          {...(onDraftStackRetry && { onDraftRetry: onDraftStackRetry })}
          name={workspace.stackName}
          workspaceRoot={workspace.root}
          member={stackMember}
          refresh={refresh}
          items={state.items}
          workers={state.subagents}
          onMemberChange={onStackMemberChange}
        />
      )}
      {workspace && (!workspace.stackName || workspace.linked) && (
        <div
          className={`hidden h-6 shrink-0 items-center gap-1.5 text-xs text-muted-foreground ${workspace.stackName ? "@sm:flex" : "@min-[14rem]:flex"}`}
        >
          {!workspace.stackName && (
            <span className="hidden h-6 items-center gap-1.5 @md:flex">
              <ExtendingText className="max-w-20 font-medium @2xl:max-w-36">
                {project}
              </ExtendingText>
              <ChevronRight aria-hidden="true" className="size-3" />
            </span>
          )}
          <BranchMenu
            key={workspace.root}
            root={workspace.root}
            branch={branch}
            details={checkoutDetails}
            disabledReason={
              workspace.stackName
                ? "Switch branches inside each repository of the stack"
                : state.run
                  ? "Wait for the reply to finish before switching branches"
                  : undefined
            }
          />
          {workspace.linked && (
            <span className="hidden h-6 shrink-0 items-center rounded-full border border-border bg-muted/50 px-2 @lg:flex">
              worktree
            </span>
          )}
          <ChevronRight
            aria-hidden="true"
            className="hidden size-3 @sm:block"
          />
        </div>
      )}
      <h1 className="mr-auto flex h-6 min-w-0 items-center text-sm font-semibold">
        <ExtendingText>{title}</ExtendingText>
      </h1>
      <HoverCard content="Commands and shortcuts (Ctrl+K)">
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Commands and shortcuts"
          aria-keyshortcuts="Control+k"
          onClick={onCommands}
        >
          <Search aria-hidden="true" />
        </Button>
      </HoverCard>
      <WorkspaceActions
        key={workspace?.root}
        project={workspace?.stackName ? commandRoot : workspace?.mainRoot}
        cwd={commandRoot}
        members={workspace?.stackMembers}
        onChoose={onStackMemberChange}
        onRunTask={onRunTask}
      />
    </header>
  );
}
