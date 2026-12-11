import { ListCollapse } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef } from "react";
import { Button } from "@/components/ui/button";
import logo from "../assets/logo.png";
import { useToast } from "../components/ui/toast";
import type {
  AssistantAuthor,
  ChatMessage,
  CompactionMarker,
  TimelineItem,
  ToolActivity,
} from "../engine/pi-events";
import { formatEffort, type ModelSettings } from "../engine/pi-workspace-state";
import type { usePiWorkspace } from "../engine/use-pi-workspace";
import { openFileLink } from "../workspace/files/file-links";
import { ChangeSummary } from "../workspace/files/git-changes";
import { ImageViewerProvider } from "./image-viewer";
import { Markdown } from "./lazy-markdown";
import type { MentionContext } from "./mention-editor";
import { MessageMeta } from "./message-meta";
import { replyChanges } from "./reply-changes";
import {
  activityEnd,
  formatDuration,
  idleAfter,
  THOUGHT_GRACE_MS,
  toolStart,
  useRunClock,
} from "./reply-stats";
import { SubagentGroup, type SubagentItem } from "./subagent-group";
import { ToolGroup } from "./tool-calls";
import {
  type MentionCheckout,
  useMentionSessions,
} from "./use-mention-sessions";
import { useTranscriptHistory } from "./use-transcript-history";
import { PendingSteers, UserMessage } from "./user-message";

type Segment =
  | { kind: "text"; id: string; text: string }
  | { kind: "progress"; id: string; text: string }
  | { kind: "tools"; id: string; items: ToolActivity[] }
  | { kind: "subagents"; id: string; items: SubagentItem[] }
  | { kind: "answers"; id: string; item: ToolActivity }
  | { kind: "thought"; id: string; ms: number };

type Block =
  | { kind: "user"; message: ChatMessage }
  | { kind: "compaction"; marker: CompactionMarker }
  | {
      kind: "assistant";
      id: string;
      author: AssistantAuthor | null;
      segments: Segment[];
      /** When this stretch of agent work began: the prompt, or the end of the reply part before a compaction. */
      since: number | undefined;
      firstAt: number | undefined;
      lastAt: number | undefined;
      tokens: number;
    };

/** Bundles everything between user prompts into one assistant reply. */
function toBlocks(items: TimelineItem[]): Block[] {
  const blocks: Block[] = [];
  // Each subagent shows as one row per reply, however many calls continue it.
  let runs = new Map<string, { items: SubagentItem[]; index: number }>();
  let since: number | undefined;
  // When the agent went idle, and the segment index where that thinking belongs.
  let idle: number | undefined;
  let idleAt = 0;
  for (const item of items) {
    if (item.kind === "message" && item.role === "user") {
      blocks.push({ kind: "user", message: item });
      runs = new Map();
      since = item.sentAt;
      idle = idleAfter(idle, item);
      idleAt = 0;
      continue;
    }
    if (item.kind === "compaction") {
      const previous = blocks.at(-1);
      if (previous?.kind === "assistant") since = previous.lastAt ?? since;
      blocks.push({ kind: "compaction", marker: item });
      idle = undefined;
      idleAt = 0;
      continue;
    }
    let block = blocks.at(-1);
    if (block?.kind !== "assistant") {
      block = {
        kind: "assistant",
        id: item.id,
        author: null,
        segments: [],
        since,
        firstAt: undefined,
        lastAt: undefined,
        tokens: 0,
      };
      blocks.push(block);
    }
    const at = activityEnd(item);
    if (at !== undefined) {
      block.firstAt ??= at;
      block.lastAt = Math.max(block.lastAt ?? at, at);
    }
    if (item.kind === "tool") {
      const start = toolStart(item);
      const gap = start !== undefined && idle !== undefined ? start - idle : 0;
      // Thinking precedes any text the model wrote before this call.
      if (gap >= THOUGHT_GRACE_MS)
        block.segments.splice(idleAt, 0, {
          kind: "thought",
          id: `thought:${item.id}`,
          ms: gap,
        });
      idle = idleAfter(idle, item);
    }
    const last = block.segments.at(-1);
    // Calls now return at once and the worker's reply arrives later as a report; both join the subagent rows.
    if (
      item.kind === "subagent-report" ||
      (item.kind === "tool" &&
        ((item.name === "subagent" &&
          (item.delegation || !item.subagent?.transcript.length)) ||
          (item.name === "repo_work" && item.delegation)))
    ) {
      if (last?.kind === "subagents") last.items.push(item);
      else
        block.segments.push({ kind: "subagents", id: item.id, items: [item] });
      if (item.kind === "subagent-report") idle = idleAfter(idle, item);
      idleAt = block.segments.length;
      continue;
    }
    if (item.kind === "message") {
      block.author = item.author ?? block.author;
      if (item.text.trim()) {
        block.tokens += item.tokens ?? 0;
        block.segments.push({
          kind: item.progress ? "progress" : "text",
          id: item.id,
          text: item.text,
        });
      }
    } else if (item.answers?.length) {
      block.segments.push({ kind: "answers", id: item.id, item });
    } else {
      const kind =
        item.name === "subagent" || item.name === "repo_work"
          ? "subagents"
          : "tools";
      // Each repo_work call starts a fresh worker, so only subagents continue a run.
      const runId =
        item.name === "subagent"
          ? (item.subagent?.id ??
            (typeof item.args?.id === "string" ? item.args.id : undefined))
          : undefined;
      const earlier = runId ? runs.get(runId) : undefined;
      if (earlier) {
        // The latest call carries the whole transcript; keep the first task.
        const first = earlier.items[earlier.index];
        earlier.items[earlier.index] = {
          ...item,
          args: (first?.kind === "tool" && first.args) || item.args,
        };
        continue;
      }
      let segmentItems: SubagentItem[];
      if (last?.kind === kind) {
        last.items.push(item);
        segmentItems = last.items;
      } else if (kind === "subagents") {
        segmentItems = [item];
        block.segments.push({ kind, id: item.id, items: segmentItems });
      } else {
        segmentItems = [item];
        block.segments.push({ kind, id: item.id, items: [item] });
      }
      if (runId)
        runs.set(runId, {
          items: segmentItems,
          index: segmentItems.length - 1,
        });
    }
    if (item.kind === "tool") idleAt = block.segments.length;
  }
  return blocks;
}

function lastUserSentAt(blocks: Block[]) {
  const last = blocks.at(-1);
  return last?.kind === "user" ? last.message.sentAt : undefined;
}

/** Live time since the agent last went idle, in the status line. */
function ThinkingTime({ since }: { since: number }) {
  const now = useRunClock(true) ?? since;
  return (
    <span className="tabular-nums">
      {formatDuration(Math.max(0, now - since))}
    </span>
  );
}

function authorLabel(
  author: AssistantAuthor | null | undefined,
  models: ModelSettings["models"] | undefined,
) {
  if (!author) return "ARMETIQ";
  const name = models?.find(
    ({ id, provider }) =>
      id === author.model && (!author.provider || provider === author.provider),
  )?.name;
  return `${name ?? author.model} · ${formatEffort(author.effort ?? "unknown")}`;
}

const tokenFormat = new Intl.NumberFormat(undefined, { notation: "compact" });

function CompactionDivider({ marker }: { marker: CompactionMarker }) {
  return (
    <div className="flex items-center gap-3 py-1 text-xs text-muted-foreground">
      <span aria-hidden="true" className="h-px flex-1 bg-border" />
      <span className="flex items-center gap-1.5">
        <ListCollapse aria-hidden="true" className="size-3.5" />
        Context compacted
        {marker.tokensBefore !== null &&
          ` · ${tokenFormat.format(marker.tokensBefore)} tokens summarized`}
      </span>
      <span aria-hidden="true" className="h-px flex-1 bg-border" />
    </div>
  );
}

function Answers({ item }: { item: ToolActivity }) {
  return (
    <dl
      aria-label="Your answers"
      className="space-y-1.5 border-l-2 border-primary/60 py-0.5 pl-3 text-sm"
    >
      {item.answers?.map(({ question, answer }, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: questions can repeat and this list never reorders
        <div key={index}>
          <dt className="text-xs text-muted-foreground wrap-anywhere">
            {question}
          </dt>
          <dd className="font-medium wrap-anywhere">{answer}</dd>
        </div>
      ))}
    </dl>
  );
}

function AssistantReply({
  author,
  segments,
  liveText,
  models,
  stats,
  running = false,
  runningSince,
  root,
}: {
  /** Workspace root, so changed files show relative paths. */
  root?: string | undefined;
  author: AssistantAuthor | null | undefined;
  segments: Segment[];
  liveText?: string | undefined;
  models: ModelSettings["models"] | undefined;
  stats?: Extract<Block, { kind: "assistant" }> | undefined;
  /** This reply belongs to the run in progress. */
  running?: boolean;
  /** Start of a reply in progress that has no recorded activity yet. */
  runningSince?: number | undefined;
}) {
  const start = stats?.since ?? stats?.firstAt ?? runningSince;
  const toast = useToast();
  const changes = useMemo(
    () =>
      replyChanges(
        segments.flatMap((segment): ToolActivity[] =>
          segment.kind === "tools"
            ? segment.items
            : segment.kind === "subagents"
              ? segment.items.filter(
                  (item): item is ToolActivity => item.kind === "tool",
                )
              : [],
        ),
        root,
      ),
    [segments, root],
  );
  return (
    <article className="min-w-0 space-y-2 py-0.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <p className="text-[0.7rem] font-semibold wrap-anywhere text-primary">
          {authorLabel(author, models)}
        </p>
        {(stats || running) && (
          <MessageMeta
            sentAt={stats?.firstAt}
            tokens={stats?.tokens}
            durationMs={
              start !== undefined && stats?.lastAt !== undefined
                ? stats.lastAt - start
                : undefined
            }
            runningSince={running ? start : undefined}
          />
        )}
      </div>
      {segments.map((segment) =>
        segment.kind === "text" ? (
          <Markdown key={segment.id} text={segment.text} />
        ) : segment.kind === "progress" ? (
          <div
            key={segment.id}
            className="space-y-0.5 border-l-2 border-border py-0.5 pl-3"
          >
            <p className="text-xs font-medium text-muted-foreground">
              Progress
            </p>
            <Markdown text={segment.text} />
          </div>
        ) : segment.kind === "thought" ? (
          <p
            key={segment.id}
            className="text-xs text-muted-foreground tabular-nums"
          >
            Thought for {formatDuration(segment.ms)}
          </p>
        ) : segment.kind === "answers" ? (
          <Answers key={segment.id} item={segment.item} />
        ) : segment.kind === "subagents" ? (
          <SubagentGroup key={segment.id} items={segment.items} />
        ) : (
          <ToolGroup key={segment.id} items={segment.items} />
        ),
      )}
      {liveText && (
        <div aria-live="off">
          <Markdown text={liveText} />
        </div>
      )}
      <ChangeSummary
        files={changes}
        className=""
        onOpenFile={(path) => {
          const error = openFileLink(path);
          if (error)
            toast.show({
              id: `open-file:${path}`,
              tone: "error",
              message: error,
            });
        }}
      />
    </article>
  );
}

function EmptyConversation({
  title,
  children,
  action,
  tour,
  promptReady,
}: {
  title: string;
  children: ReactNode;
  action?: ReactNode;
  tour?: ReactNode;
  promptReady?: boolean;
}) {
  const actionSlot = useRef<HTMLDivElement>(null);
  const guided = Boolean(tour);
  const wasGuided = useRef(guided);
  // Each tour step replaces the focused control, so hand focus to the next action.
  // biome-ignore lint/correctness/useExhaustiveDependencies: refocus when the step changes or the prompt unlocks
  useEffect(() => {
    // Leaving the tour removes the focused button, so that transition also moves focus.
    if (!guided && !wasGuided.current) return;
    const next =
      actionSlot.current?.querySelector("button") ??
      document.getElementById("prompt");
    next?.focus();
    // The prompt stays disabled until Pi is ready, so retry when it unlocks.
    wasGuided.current = guided || document.activeElement !== next;
  }, [guided, title, promptReady]);
  return (
    <div className="grid min-h-full place-items-center px-5 py-10 text-center">
      <div className="max-w-sm">
        <img
          src={logo}
          alt=""
          className="mx-auto mb-4 size-16 opacity-90 drop-shadow-[0_0_18px_oklch(0.82_0.13_200/0.25)]"
        />
        {tour}
        <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
        <p className="mt-1.5 text-sm leading-6 text-muted-foreground">
          {children}
        </p>
        {action && (
          <div ref={actionSlot} className="mt-4 flex justify-center">
            {action}
          </div>
        )}
      </div>
    </div>
  );
}

export function ConversationTranscript({
  state,
  liveText,
  emptyConversation,
  needsProvider,
  workspaceButton,
  newButton,
  oneOffButton,
  connectButton,
  tour,
  mentionCheckouts,
  onOpenSession,
  onOpenFile,
  onEditSteer,
  onSendSteersNow,
}: {
  state: ReturnType<typeof usePiWorkspace>["state"];
  onEditSteer: (id: string) => void;
  onSendSteersNow: () => void;
  liveText: string;
  emptyConversation: boolean;
  needsProvider: boolean;
  workspaceButton: ReactNode;
  newButton: ReactNode;
  oneOffButton: ReactNode;
  connectButton: ReactNode;
  tour: ReactNode;
  /** Repository checkouts whose saved sessions sent mentions can name. */
  mentionCheckouts: MentionCheckout[];
  /** Opens a session, switching workspace when needed; resolves to an error message. */
  onOpenSession: (
    id: string,
    checkout: string,
    mainRoot: string,
    stackName: string | null,
  ) => Promise<string | undefined>;
  onOpenFile: ((path: string) => void) | undefined;
}) {
  const { operation, workspace, modelSettings, run } = state;
  const session = state.session?.setup ? null : state.session;
  const connecting = session?.connected && !session.ready;
  const activity = connecting
    ? "Connecting to Pi engine…"
    : !run
      ? ""
      : state.stopping
        ? "Stopping run…"
        : state.dialogs.length
          ? "Waiting for your answer"
          : "Thinking…";
  const active = modelSettings?.active;
  const liveAuthor =
    state.liveAuthor ??
    (run && active
      ? {
          provider: active.provider,
          model: active.id,
          effort: modelSettings.effort,
        }
      : null);
  const blocks = useMemo(() => toBlocks(state.items), [state.items]);
  const thinkingSince = useMemo(
    () => state.items.reduce<number | undefined>(idleAfter, undefined),
    [state.items],
  );
  const skills = modelSettings?.skills;
  const currentId = session?.id;
  const toast = useToast();
  const mentionSessions = useMentionSessions(
    mentionCheckouts,
    currentId,
  )?.sessions;
  const mentions = useMemo<MentionContext>(() => {
    const known = new Map(
      (mentionSessions ?? []).map((saved) => [saved.id, saved]),
    );
    return {
      sessionTitles: new Map(
        [...known.values()].map(({ id, title }) => [id, title.trim() || id]),
      ),
      skillNames: new Set((skills ?? []).map(({ name }) => name)),
      openSession: (id: string) => {
        const saved = known.get(id);
        if (!saved || id === currentId) return;
        void onOpenSession(
          id,
          saved.root,
          saved.mainRoot,
          saved.stackName,
        ).then((failure) => {
          if (failure)
            toast.show({
              id: `open-session:${id}`,
              tone: "error",
              message: failure,
            });
        });
      },
      openFile: onOpenFile,
    };
  }, [mentionSessions, skills, currentId, onOpenSession, onOpenFile, toast]);
  const {
    scroll,
    log,
    observeMessages,
    firstBlock,
    showOlder,
    rememberPosition,
  } = useTranscriptHistory(
    connecting ? null : (session?.id ?? null),
    blocks.length,
  );
  return (
    <section
      ref={scroll}
      aria-label="Conversation transcript"
      className="min-h-0 flex-1 overflow-y-auto focus-visible:-outline-offset-2"
      tabIndex={-1}
      onScroll={(event) => rememberPosition(event.currentTarget)}
    >
      {operation === "restore" ? (
        <EmptyConversation title="Restoring workspace…">
          Reopening your last checkout.
        </EmptyConversation>
      ) : !workspace && !session && operation !== "start" ? (
        <EmptyConversation
          title="Start a conversation"
          action={
            <div className="flex flex-wrap justify-center gap-2">
              {workspaceButton}
              {oneOffButton}
            </div>
          }
          tour={tour}
        >
          Open a project folder for files and saved sessions, or ask a quick
          question without saving the conversation.
        </EmptyConversation>
      ) : !session ? (
        <EmptyConversation
          title={
            operation === "start" ? "Preparing session…" : "Start a session"
          }
          action={operation === "start" ? undefined : newButton}
          tour={operation === "start" ? undefined : tour}
        >
          {operation === "start"
            ? "First use may download the Pi engine. This can take a moment."
            : "A session is a conversation about this project. Past sessions stay in the sidebar."}
        </EmptyConversation>
      ) : connecting && emptyConversation ? (
        <EmptyConversation
          title={
            session.resumed ? "Loading conversation…" : "Starting Pi engine…"
          }
        >
          {session.resumed
            ? "Restoring the chat and connecting to the Pi engine."
            : "Getting your session ready to send a message."}
        </EmptyConversation>
      ) : emptyConversation ? (
        needsProvider ? (
          <EmptyConversation title="Connect a provider" action={connectButton}>
            Sign in with an account or API key to pick a model.
          </EmptyConversation>
        ) : modelSettings && !modelSettings.active ? (
          <EmptyConversation
            title="Choose a model"
            tour={tour}
            promptReady={session.ready}
          >
            Pick a provider and model below to start.
          </EmptyConversation>
        ) : (
          <EmptyConversation
            title={workspace ? "What are we building?" : "What’s on your mind?"}
            tour={tour}
            promptReady={session.ready}
          >
            {workspace
              ? "Describe a task or ask about this project."
              : "This conversation isn’t saved. It ends when you start another session or open a project."}
          </EmptyConversation>
        )
      ) : (
        <ImageViewerProvider items={state.items} root={workspace?.root}>
          <div
            ref={observeMessages}
            className="mx-auto max-w-3xl px-4 py-5 sm:px-6"
          >
            {!connecting && firstBlock > 0 && (
              <div className="mb-4 flex justify-center">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => showOlder(true)}
                >
                  Show older messages
                </Button>
              </div>
            )}
            <div
              ref={log}
              role="log"
              aria-label="Messages and tool activity"
              className="space-y-3"
            >
              {blocks
                .slice(firstBlock)
                .map((block, index) =>
                  block.kind === "compaction" ? (
                    <CompactionDivider
                      key={`compaction:${block.marker.id}`}
                      marker={block.marker}
                    />
                  ) : block.kind === "user" ? (
                    <UserMessage
                      key={`user:${block.message.id}`}
                      message={block.message}
                      mentions={mentions}
                    />
                  ) : (
                    <AssistantReply
                      key={`reply:${block.id}`}
                      author={
                        block.author ??
                        (run &&
                        firstBlock + index === blocks.length - 1 &&
                        state.items
                          .slice(run.firstItem)
                          .some(({ id }) => id === block.id)
                          ? liveAuthor
                          : null)
                      }
                      segments={block.segments}
                      stats={block}
                      running={Boolean(
                        run &&
                          firstBlock + index === blocks.length - 1 &&
                          state.items
                            .slice(run.firstItem)
                            .some(({ id }) => id === block.id),
                      )}
                      liveText={
                        firstBlock + index === blocks.length - 1
                          ? liveText
                          : undefined
                      }
                      models={modelSettings?.models}
                      root={workspace?.root}
                    />
                  ),
                )}
              {(liveText || (run && liveAuthor)) &&
                blocks.at(-1)?.kind !== "assistant" && (
                  <AssistantReply
                    author={liveAuthor}
                    segments={[]}
                    liveText={liveText}
                    running={Boolean(run)}
                    runningSince={lastUserSentAt(blocks)}
                    models={modelSettings?.models}
                  />
                )}
              <PendingSteers
                state={state}
                mentions={mentions}
                onEdit={onEditSteer}
                onSendNow={onSendSteersNow}
              />
            </div>
            <p
              role="status"
              className="flex items-center gap-2 text-xs text-muted-foreground not-empty:mt-3"
            >
              {activity === "Thinking…" && (
                <span
                  aria-hidden="true"
                  className="size-1.5 rounded-full bg-primary motion-safe:animate-pulse"
                />
              )}
              {activity}
              {activity === "Thinking…" &&
                thinkingSince !== undefined &&
                Number.isFinite(thinkingSince) && (
                  <ThinkingTime since={thinkingSince} />
                )}
            </p>
          </div>
        </ImageViewerProvider>
      )}
    </section>
  );
}
