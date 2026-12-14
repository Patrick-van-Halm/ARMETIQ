import { OptionSelect } from "@/components/option-select";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import type { SshConnection } from "./ssh-connection-fields";
import { connectionId } from "./ssh-connections";

export function SavedConnectionSelect({
  saved,
  selection,
  selected,
  forget,
  pending,
  onSelect,
  onEdit,
  onAskForget,
  onForget,
  onCancelForget,
}: {
  saved: SshConnection[];
  selection: string;
  selected: SshConnection | undefined;
  forget: boolean;
  pending: boolean;
  onSelect: (id: string) => void;
  onEdit: (entry: SshConnection) => void;
  onAskForget: () => void;
  onForget: (entry: SshConnection) => void;
  onCancelForget: () => void;
}) {
  const recent = saved[0];
  return (
    <div className="block space-y-1">
      <Label htmlFor="remote-saved-connections">Saved connections</Label>
      <OptionSelect
        id="remote-saved-connections"
        value={selection}
        disabled={pending}
        placeholder="Choose a connection"
        options={[
          { value: "new", label: "New connection" },
          ...saved.map((entry) => ({
            value: connectionId(entry),
            label: `${entry.user}@${entry.host}:${entry.port} (${entry.auth === "key" ? "Key" : "Password"})${entry === recent ? " · Last used" : ""}`,
          })),
        ]}
        onValueChange={onSelect}
      />
      {selected && (
        <div className="flex flex-wrap gap-1">
          <Button
            size="sm"
            variant="ghost"
            disabled={pending}
            onClick={() => onEdit(selected)}
          >
            Edit details
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={pending}
            onClick={onAskForget}
          >
            Forget…
          </Button>
        </div>
      )}
      {selected && forget && (
        <div className="space-y-2 text-xs text-muted-foreground">
          <p>
            {selected.stored
              ? "Removes the saved password too. Workspaces using it will need a new sign-in."
              : "Removes the saved entry. Files and known host keys stay in place."}
          </p>
          <Button
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => onForget(selected)}
          >
            Forget connection
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={pending}
            onClick={onCancelForget}
          >
            Cancel
          </Button>
        </div>
      )}
    </div>
  );
}
