import { useState } from "react";
import { Button } from "../components/ui/button";
import { displayPath } from "../display-path";
import type { usePiWorkspace } from "../engine/use-pi-workspace";
import { clearRecovery, type Destination, recoveryEntries } from "./activity";

type Pi = ReturnType<typeof usePiWorkspace>;

export function Recovery({
  pi,
  open,
}: {
  pi: Pi;
  open: (destination: Destination) => void;
}) {
  const [entries, setEntries] = useState(recoveryEntries);
  const [discarding, setDiscarding] = useState<string>();
  const state = pi.state;
  return (
    <div className="grid gap-2">
      <p className="text-xs text-muted-foreground">
        Review saved work before continuing. Nothing is sent automatically.
      </p>
      {!entries.length && <p>Nothing to recover.</p>}
      {entries.map(({ destination, running, draft, queued }) => {
        const id = destination.sessionId;
        const active = id === state.session?.id;
        return (
          <div key={id} className="border-b py-2">
            <Button
              variant="ghost"
              className="max-w-full"
              onClick={() => open(destination)}
            >
              <span className="truncate" title={destination.root}>
                {displayPath(destination.root)} · {id.slice(0, 8)}
              </span>
            </Button>
            <div className="flex items-center gap-2 px-2 text-xs">
              {[
                running &&
                  (pi.getSessionView(id)?.run ? "Running" : "Interrupted"),
                draft && "Draft",
                queued > 0 &&
                  `${queued} ${queued === 1 ? "follow-up" : "follow-ups"}`,
              ]
                .filter(Boolean)
                .join(" · ")}
              {running && !pi.getSessionView(id)?.run && !draft && !queued && (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    clearRecovery(id);
                    setEntries(recoveryEntries());
                  }}
                >
                  Dismiss
                </Button>
              )}
            </div>
            {active &&
              state.recoveredQueue.map((prompt) => (
                <div key={prompt.id} className="space-y-2 px-2 py-1">
                  <p className="line-clamp-4 break-words">{prompt.text}</p>
                  {Boolean(state.draft || state.draftImages.length) && (
                    <p className="text-xs text-muted-foreground">
                      Finish or clear the current draft first.
                    </p>
                  )}
                  <div className="flex items-center gap-2">
                    <Button
                      size="xs"
                      disabled={!!(state.draft || state.draftImages.length)}
                      onClick={() => {
                        pi.recoverFollowUp(prompt.id);
                        open(destination);
                      }}
                    >
                      Move to draft
                    </Button>
                    {discarding === prompt.id ? (
                      <>
                        <Button
                          size="xs"
                          variant="destructive"
                          onClick={() => {
                            pi.recoverFollowUp(prompt.id, true);
                            setDiscarding(undefined);
                            setEntries(recoveryEntries());
                          }}
                        >
                          Discard for good
                        </Button>
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() => setDiscarding(undefined)}
                        >
                          Keep
                        </Button>
                      </>
                    ) : (
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => setDiscarding(prompt.id)}
                      >
                        Discard
                      </Button>
                    )}
                  </div>
                </div>
              ))}
          </div>
        );
      })}
    </div>
  );
}
