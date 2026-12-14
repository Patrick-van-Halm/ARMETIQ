import { ChevronDown, Plus } from "lucide-react";
import type { Ref } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { HoverCard } from "@/components/ui/hover-card";

export type ShellProfile = { id: string; label: string };

export function ConsoleNewTab({
  addButton,
  canAddTab,
  remote,
  profiles,
  profileError,
  onAdd,
}: {
  addButton: Ref<HTMLButtonElement>;
  canAddTab: boolean;
  /** Shell kind of a WSL or SSH folder, which always opens on that machine. */
  remote: string | undefined;
  profiles: ShellProfile[] | undefined;
  profileError: boolean;
  onAdd: (profile?: string) => void;
}) {
  return (
    <div className="flex shrink-0 items-center">
      <HoverCard
        content={
          remote
            ? `New ${remote} terminal tab`
            : "New terminal tab with the default shell"
        }
        align="end"
      >
        <Button
          ref={addButton}
          size="icon-xs"
          variant="ghost"
          disabled={!canAddTab}
          aria-label="New terminal tab"
          onClick={() => onAdd()}
          className="relative"
        >
          <Plus aria-hidden="true" />
        </Button>
      </HoverCard>
      {!remote && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <HoverCard content={"Choose a shell for a new tab"} align="end">
              <Button
                size="icon-xs"
                variant="ghost"
                disabled={!canAddTab}
                aria-label="Choose a shell"
                className="relative"
              >
                <ChevronDown aria-hidden="true" />
              </Button>
            </HoverCard>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="end" className="min-w-44">
            {profiles?.map((profile) => (
              <DropdownMenuItem
                key={profile.id}
                onSelect={() => onAdd(profile.id)}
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
  );
}
