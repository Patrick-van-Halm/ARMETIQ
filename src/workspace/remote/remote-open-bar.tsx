import { ExtendingText } from "@/components/ui/extending-text";
import { HoverCard } from "@/components/ui/hover-card";
import { Button } from "../../components/ui/button";

export function RemoteOpenBar({
  kind,
  path,
  opening,
  disabled,
  onOpen,
}: {
  kind: "wsl" | "ssh";
  path: string;
  opening: boolean;
  disabled: boolean;
  onOpen: () => void;
}) {
  return (
    <div className="flex items-center gap-3 border-t border-border pt-3">
      <p role="status" className="min-w-0 flex-1 text-xs text-muted-foreground">
        {opening ? (
          <HoverCard content={path}>
            <span className="block truncate">{`Opening… The first time can take a minute while ARMETIQ sets up ${kind === "wsl" ? "WSL" : "the server"}.`}</span>
          </HoverCard>
        ) : (
          <ExtendingText className="font-mono">{path}</ExtendingText>
        )}
      </p>
      <HoverCard content="Open this folder (Ctrl+Enter)" align="end">
        <Button
          disabled={disabled}
          aria-keyshortcuts="Control+Enter"
          onClick={onOpen}
        >
          Open folder
        </Button>
      </HoverCard>
    </div>
  );
}
