import { Copy } from "lucide-react";
import { useId, useState, useSyncExternalStore } from "react";
import { Button } from "../components/ui/button";
import type { CheckoutSessions } from "../engine/pi-events";
import {
  getTrace,
  getTraceSessions,
  subscribeTrace,
} from "../engine/run-trace";
import { TraceRunCard } from "./trace-run-card";
import {
  formatCost,
  formatDuration,
  formatTokens,
  groupRuns,
  type SessionTrace,
  summarize,
  type TraceGroup,
} from "./trace-runs";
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
            ? "Copied displayed telemetry to the clipboard."
            : "Could not copy telemetry. Try again."}
        </p>
      )}
    </>
  );
}

/** Runs drawn at once; older runs stay recorded and load on request. */
const pageSize = 50;

function Summary({ groups }: { groups: readonly TraceGroup[] }) {
  const s = summarize(groups);
  const stats = [
    ["Runs", `${s.runs}`, s.failedRuns ? `${s.failedRuns} failed` : undefined],
    [
      "Median first visible text",
      s.firstVisibleTextMs === undefined
        ? "—"
        : formatDuration(s.firstVisibleTextMs),
    ],
    [
      "Median run time",
      s.durationMs === undefined ? "—" : formatDuration(s.durationMs),
    ],
    [
      "Tokens in / out",
      s.usage.input === undefined && s.usage.output === undefined
        ? "—"
        : `${formatTokens(s.usage.input ?? 0)} / ${formatTokens(s.usage.output ?? 0)}`,
      s.usage.cacheRead
        ? `${formatTokens(s.usage.cacheRead)} cached`
        : undefined,
    ],
    ["Cost", s.usage.cost ? formatCost(s.usage.cost) : "—"],
    [
      "Tool calls",
      `${s.tools}`,
      s.failedTools ? `${s.failedTools} failed` : undefined,
    ],
  ] as const;
  return (
    <dl className="grid grid-cols-[repeat(auto-fit,minmax(7rem,1fr))] gap-x-4 gap-y-2">
      {stats.map(([label, value, note]) => (
        <div key={label} className="min-w-0">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="text-sm font-semibold tabular-nums">{value}</dd>
          {note && <dd className="text-xs text-destructive">{note}</dd>}
        </div>
      ))}
    </dl>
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
  const [visible, setVisible] = useState(pageSize);
  function selectSession(id: string) {
    setSelection(id);
    setVisible(pageSize);
  }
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
  const groups = groupRuns(shown, now);

  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 pb-3">
        <TraceSessionPicker
          id={scopeId}
          sessions={sessions}
          selected={filter?.id}
          now={now}
          title={(id) => titles.get(id)}
          onSelect={selectSession}
        />
        <CopyJson
          key={filter?.id ?? "all"}
          sessions={shown}
          sessionId={filter?.id}
        />
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 py-3">
        <Summary groups={groups} />
        <ol aria-label="Runs, newest first" className="space-y-3">
          {groups.slice(0, visible).map((group) => (
            <li key={group.key}>
              <TraceRunCard
                group={group}
                now={now}
                {...(!filter && {
                  sessionLabel: sessionLabel(group.sessionId),
                  onSelectSession: () => {
                    document.getElementById(scopeId)?.focus();
                    selectSession(group.sessionId);
                  },
                })}
              />
            </li>
          ))}
        </ol>
        {groups.length > visible && (
          <Button
            variant="outline"
            size="sm"
            className="w-full"
            onClick={() => setVisible((count) => count + pageSize)}
          >
            Show older runs ({groups.length - visible} more)
          </Button>
        )}
      </div>
    </>
  );
}
