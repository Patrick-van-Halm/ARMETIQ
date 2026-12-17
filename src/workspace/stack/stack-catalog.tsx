import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Button } from "../../components/ui/button";
import { InlineError } from "../../components/ui/inline-error";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { errorText } from "../../engine/pi-events";
import { type Stack, targetLabel } from "./stack-members";

type Catalog = { active: Stack[]; archived: Stack[] };

export function StackCatalog({
  onEdit,
  onCopy,
  onBusy,
}: {
  onEdit: (stack: Stack) => void;
  onCopy: (stack: Stack) => void;
  onBusy: (busy: boolean) => void;
}) {
  const [catalog, setCatalog] = useState<Catalog>();
  const [edit, setEdit] = useState<Stack>();
  const [name, setName] = useState("");
  const [confirm, setConfirm] = useState<string>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt explicitly reloads the catalog after a change or failure.
  useEffect(() => {
    let live = true;
    void Promise.all([
      invoke<Stack[]>("list_stacks"),
      invoke<Stack[]>("list_archived_stacks"),
    ]).then(
      ([active, archived]) => {
        if (live) setCatalog({ active, archived });
      },
      (failure: unknown) => {
        if (live) setError(errorText(failure, "Could not load saved stacks."));
      },
    );
    return () => {
      live = false;
    };
  }, [attempt]);

  async function archive(stack: Stack, archived: boolean) {
    setPending(true);
    onBusy(true);
    setError(undefined);
    try {
      await invoke("set_stack_archived", { id: stack.id, archived });
      setConfirm(undefined);
      setCatalog(undefined);
      setAttempt((value) => value + 1);
    } catch (failure) {
      setError(errorText(failure, "Could not update the stack archive."));
    } finally {
      setPending(false);
      onBusy(false);
    }
  }

  async function rename(stack: Stack) {
    setPending(true);
    onBusy(true);
    setError(undefined);
    try {
      await invoke("rename_stack", {
        id: stack.id,
        expectedName: stack.name,
        name,
      });
      setEdit(undefined);
      setCatalog(undefined);
      setAttempt((value) => value + 1);
    } catch (failure) {
      setError(errorText(failure, "Could not rename the stack."));
    } finally {
      setPending(false);
      onBusy(false);
    }
  }

  return (
    <div className="min-h-0 flex-1 space-y-4 overflow-auto p-4 sm:p-6">
      <p className="text-sm text-muted-foreground">
        Archiving hides a stack from the picker. It keeps repositories, worktree
        groups and conversations. Restore it here whenever you need it.
      </p>
      {error && (
        <InlineError
          message={error}
          action={
            !catalog
              ? {
                  label: "Reload stacks",
                  onClick: () => {
                    setError(undefined);
                    setAttempt((value) => value + 1);
                  },
                }
              : undefined
          }
        />
      )}
      {!catalog && !error && (
        <p role="status" className="text-sm text-muted-foreground">
          Loading stacks…
        </p>
      )}
      {catalog &&
        ([false, true] as const).map((archived) => {
          const stacks = archived ? catalog.archived : catalog.active;
          return (
            <section key={String(archived)} className="space-y-1">
              <h3 className="text-sm font-medium">
                {archived ? "Archived" : "Saved stacks"}
              </h3>
              {stacks.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  {archived ? "No archived stacks." : "No saved stacks."}
                </p>
              )}
              <ul className="divide-y divide-border">
                {stacks.map((stack) => (
                  <li key={stack.id} className="space-y-2 py-2">
                    <p className="wrap-anywhere text-sm font-medium">
                      {stack.name}
                    </p>
                    <details className="text-xs text-muted-foreground">
                      <summary className="cursor-pointer">
                        {stack.members.length} repositories
                      </summary>
                      <ul className="space-y-1 pt-1">
                        {stack.members.map((member) => (
                          <li
                            className="wrap-anywhere"
                            key={`${targetLabel(member.target)}:${member.path}`}
                          >
                            {targetLabel(member.target)} · {member.path}
                          </li>
                        ))}
                      </ul>
                    </details>
                    {edit?.id === stack.id ? (
                      <form
                        className="space-y-2"
                        onSubmit={(event) => {
                          event.preventDefault();
                          void rename(stack);
                        }}
                      >
                        <Label htmlFor="saved-stack-name">Name</Label>
                        <Input
                          id="saved-stack-name"
                          value={name}
                          onChange={(event) => setName(event.target.value)}
                          maxLength={80}
                          required
                          readOnly={pending}
                        />
                        <div className="flex gap-2">
                          <Button
                            size="sm"
                            type="submit"
                            disabled={pending || !name.trim()}
                          >
                            Save name
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={pending}
                            onClick={() => setEdit(undefined)}
                          >
                            Cancel
                          </Button>
                        </div>
                      </form>
                    ) : confirm === stack.id ? (
                      <div className="space-y-2">
                        <p className="text-xs text-muted-foreground">
                          Restore it here to open it again.
                        </p>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={pending}
                          onClick={() => void archive(stack, true)}
                        >
                          Archive stack
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={pending}
                          onClick={() => setConfirm(undefined)}
                        >
                          Cancel
                        </Button>
                      </div>
                    ) : (
                      <div className="flex flex-wrap gap-1">
                        {archived ? (
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={pending}
                            onClick={() => void archive(stack, false)}
                          >
                            Restore
                          </Button>
                        ) : (
                          <>
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={pending}
                              onClick={() => {
                                setConfirm(undefined);
                                setName(stack.name);
                                setEdit(stack);
                              }}
                            >
                              Rename
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={pending}
                              onClick={() => onEdit(stack)}
                            >
                              Edit repositories
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={pending}
                              onClick={() => onCopy(stack)}
                            >
                              Copy configuration
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={pending}
                              onClick={() => {
                                setEdit(undefined);
                                setConfirm(stack.id);
                              }}
                            >
                              Archive…
                            </Button>
                          </>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
    </div>
  );
}
