import { Copy } from "lucide-react";
import { useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "../components/ui/button";
import type { CheckoutSessions } from "../engine/pi-events";
import {
  getTrace,
  getTraceSessions,
  subscribeTrace,
} from "../engine/run-trace";
import {
  type ActivityFilter,
  analyzeActivity,
  filterActivity,
} from "./run-telemetry-activity";
import { TelemetrySummary } from "./run-telemetry-insights";
import { TraceRunCard } from "./trace-run-card";
import { groupRuns, type SessionTrace } from "./trace-runs";
import { TraceSessionPicker } from "./trace-session-picker";

function createSessionSnapshot() {
  // `now` is captured with each change so running steps are drawn against
  // the time of the latest event, keeping render pure.
  let snapshot: { sessions: readonly SessionTrace[]; now: number } = {
    sessions: [],
    now: 0,
  };
  return () => {
    const ids = getTraceSessions();
    if (
      ids.length !== snapshot.sessions.length ||
      ids.some((id, index) => {
        const previous = snapshot.sessions[index];
        return previous?.id !== id || previous.events !== getTrace(id);
      })
    ) {
      snapshot = {
        sessions: ids.map((id) => ({ id, events: getTrace(id) })),
        now: Date.now(),
      };
    }
    return snapshot;
  };
}

function CopyJson({
  sessions,
  sessionId,
}: {
  sessions: readonly SessionTrace[];
  sessionId: string | undefined;
}) {
  const [status, setStatus] = useState<"copied" | "failed" | null>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(
        JSON.stringify(
          {
            schemaVersion: 3,
            scope: sessionId ? "selected-session" : "all-sessions",
            sessionId,
            exportedAt: new Date().toISOString(),
            events: sessions
              .flatMap(({ id, events }) =>
                events.map((event) =>
                  sessionId ? event : { ...event, sessionId: id },
                ),
              )
              .sort((a, b) => b.startedAt - a.startedAt),
          },
          null,
          2,
        ),
      );
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
  }
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => void copy()}>
        <Copy aria-hidden="true" />
        Copy JSON
      </Button>
      {status && (
        <p
          role="status"
          className={`w-full text-xs ${status === "failed" ? "text-destructive" : "text-muted-foreground"}`}
        >
          {status === "copied"
            ? "Copied telemetry for the session scope to the clipboard."
            : "Could not copy telemetry. Try again."}
        </p>
      )}
    </>
  );
}

/** Runs drawn at once; older runs stay recorded and load on request. */
const pageSize = 50;
const filterLabels = {
  model: "Model",
  tool: "Tool",
  reason: "Failure reason",
} as const;

function RunTimeline({
  sessions,
  now,
  sessionLabel,
  selectSession,
}: {
  sessions: readonly SessionTrace[];
  now: number;
  sessionLabel?: ((id: string) => string) | undefined;
  selectSession: (id: string) => void;
}) {
  const [filter, setFilter] = useState<ActivityFilter>();
  const [visible, setVisible] = useState(pageSize);
  const heading = useRef<HTMLHeadingElement>(null);
  const groups = useMemo(() => groupRuns(sessions, now), [sessions, now]);
  const activity = useMemo(() => analyzeActivity(groups), [groups]);
  const matches = filterActivity(groups, filter, activity.failures);
  const shown = matches.slice(0, visible);

  function show(next?: ActivityFilter) {
    setFilter(next);
    setVisible(pageSize);
  }

  return (
    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 py-3">
      <TelemetrySummary
        groups={groups}
        activity={activity}
        sessions={sessions.length}
        onFilter={(next) => {
          show(next);
          heading.current?.focus();
        }}
      />
      <section
        aria-label="Timeline entries"
        className="space-y-2 border-t border-border pt-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3
            ref={heading}
            tabIndex={-1}
            className="rounded-xs text-sm font-semibold focus-visible:outline-2 focus-visible:outline-ring"
          >
            Timeline
          </h3>
          <fieldset
            className="flex flex-wrap gap-1"
            aria-label="Filter timeline"
          >
            <Button
              size="sm"
              variant={filter ? "ghost" : "secondary"}
              aria-pressed={!filter}
              onClick={() => show()}
            >
              All activity
            </Button>
            <Button
              size="sm"
              variant={filter?.kind === "failures" ? "secondary" : "ghost"}
              aria-pressed={filter?.kind === "failures"}
              onClick={() => show({ kind: "failures" })}
            >
              With failures ({activity.failures.size})
            </Button>
          </fieldset>
        </div>
        <p
          role="status"
          className="text-xs text-muted-foreground wrap-anywhere"
        >
          {filter &&
            filter.kind !== "failures" &&
            `${filterLabels[filter.kind]}: ${filter.label} · `}
          {matches.length
            ? `Showing ${shown.length} of ${matches.length} timeline entries · newest first`
            : filter
              ? "No entries match this filter. Choose All activity to clear it."
              : "No runs or other timeline entries recorded for this scope."}
        </p>
        {shown.length > 0 && (
          <ol aria-label="Entries, newest first" className="space-y-3">
            {shown.map((group) => (
              <li key={group.key}>
                <TraceRunCard
                  group={group}
                  now={now}
                  sessionLabel={sessionLabel?.(group.sessionId)}
                  onSelectSession={() => selectSession(group.sessionId)}
                />
              </li>
            ))}
          </ol>
        )}
        {matches.length > visible && (
          <Button
            variant="outline"
            size="sm"
            className="w-full"
            onClick={() => setVisible((count) => count + pageSize)}
          >
            Show older entries ({matches.length - visible} more)
          </Button>
        )}
      </section>
    </div>
  );
}

export function SessionTimelines({
  checkouts,
}: {
  checkouts: readonly CheckoutSessions[];
}) {
  const [getSnapshot] = useState(createSessionSnapshot);
  const [openedAt] = useState(Date.now);
  const snapshot = useSyncExternalStore(subscribeTrace, getSnapshot);
  const { sessions } = snapshot;
  const now = Math.max(snapshot.now, openedAt);
  const [selection, setSelection] = useState("");
  const scopeId = useId();
  const filter = sessions.find(({ id }) => id === selection);
  const titles = new Map(
    checkouts.flatMap(({ sessions }) =>
      sessions.map(({ id, title }) => [id, title] as const),
    ),
  );
  function sessionLabel(id: string) {
    const title = titles.get(id);
    return title ? `${title} · ${id.slice(0, 8)}` : `Session ${id.slice(0, 8)}`;
  }

  if (!sessions.length) {
    return (
      <p className="px-4 pb-5 text-sm text-muted-foreground">
        No telemetry recorded yet. Send a message in any session to start
        recording.
      </p>
    );
  }

  const shown = filter ? [filter] : sessions;

  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 pb-3">
        <TraceSessionPicker
          id={scopeId}
          sessions={sessions}
          selected={filter?.id}
          now={now}
          title={(id) => titles.get(id)}
          onSelect={setSelection}
        />
        <CopyJson
          key={filter?.id ?? "all"}
          sessions={shown}
          sessionId={filter?.id}
        />
      </div>
      <RunTimeline
        key={filter?.id ?? "all"}
        sessions={shown}
        now={now}
        sessionLabel={filter ? undefined : sessionLabel}
        selectSession={(id) => {
          document.getElementById(scopeId)?.focus();
          setSelection(id);
        }}
      />
    </>
  );
}
