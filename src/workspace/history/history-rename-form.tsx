import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";

export function HistoryRenameForm({
  name,
  busy,
  onNameChange,
  onSave,
  onCancel,
}: {
  name: string;
  busy: boolean;
  onNameChange: (name: string) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  return (
    <form
      className="flex gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        onSave();
      }}
    >
      <Input
        aria-label="Conversation title"
        value={name}
        maxLength={120}
        required
        onChange={(event) => onNameChange(event.target.value)}
      />
      <Button size="sm" type="submit" disabled={busy || !name.trim()}>
        Save
      </Button>
      <Button
        size="sm"
        variant="ghost"
        type="button"
        disabled={busy}
        onClick={onCancel}
      >
        Cancel
      </Button>
    </form>
  );
}
