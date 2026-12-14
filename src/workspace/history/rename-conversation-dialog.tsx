import { useState } from "react";
import { Button } from "../../components/ui/button";
import { InlineError } from "../../components/ui/inline-error";
import { Input } from "../../components/ui/input";
import { Modal } from "../../components/ui/modal";
import { errorText } from "../../engine/pi-events";
import { type ConversationKey, renameConversation } from "./history-state";

export function RenameConversationDialog({
  target,
  title,
  onClose,
  onSaved,
}: {
  target: ConversationKey;
  title: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function save() {
    setBusy(true);
    setError(undefined);
    try {
      await renameConversation(target, name);
      onSaved();
    } catch (failure) {
      setError(errorText(failure, "Could not rename the conversation."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      closeDisabled={busy}
      title="Rename conversation"
      initialFocus="[data-title-input]"
      className="w-[min(26rem,calc(100%-2rem))]"
    >
      <form
        className="space-y-3 p-4"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <Input
          data-title-input
          value={name}
          onChange={(event) => setName(event.target.value)}
          aria-label="Conversation title"
          maxLength={120}
          required
        />
        {error && <InlineError message={error} />}
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button type="submit" disabled={busy || !name.trim()}>
            Save
          </Button>
        </div>
      </form>
    </Modal>
  );
}
