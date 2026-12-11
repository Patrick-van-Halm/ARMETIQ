import { FolderOpen, Globe, Layers, Plus } from "lucide-react";
import { Kbd } from "@/components/ui/kbd";
import { Button } from "../components/ui/button";

const busyClass = "aria-disabled:pointer-events-none aria-disabled:opacity-50";

export function WorkspaceMenuActions({
  busy,
  onLocal,
  onRemote,
  onNewStack,
  onOneOff,
}: {
  busy: boolean;
  onLocal: () => void;
  onRemote: () => void;
  onNewStack: () => void;
  onOneOff: () => void;
}) {
  return (
    <div className="grid shrink-0 grid-cols-2 gap-2 border-t border-border p-2">
      <Button
        aria-disabled={busy}
        aria-keyshortcuts="Alt+L"
        className={`px-2 whitespace-nowrap ${busyClass}`}
        onClick={onLocal}
      >
        <FolderOpen aria-hidden="true" /> Open Local
        <Kbd className="border-primary-foreground/20 bg-primary-foreground/10 text-current/70">
          Alt+L
        </Kbd>
      </Button>
      <Button
        variant="outline"
        aria-disabled={busy}
        aria-keyshortcuts="Alt+R"
        className={`px-2 whitespace-nowrap ${busyClass}`}
        onClick={onRemote}
      >
        <Globe aria-hidden="true" /> Open Remote <Kbd>Alt+R</Kbd>
      </Button>
      <Button
        variant="outline"
        aria-disabled={busy}
        aria-keyshortcuts="Alt+S"
        className={`col-span-2 ${busyClass}`}
        onClick={onNewStack}
      >
        <Layers aria-hidden="true" /> New stack <Kbd>Alt+S</Kbd>
      </Button>
      <Button
        variant="outline"
        disabled={busy}
        className="col-span-2"
        onClick={onOneOff}
      >
        <Plus aria-hidden="true" /> Start one-off session
      </Button>
    </div>
  );
}
