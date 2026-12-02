import { ListCollapse } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
} from "react";
import logo from "../assets/logo.png";
import type {
  AssistantAuthor,
  ChatMessage,
  CompactionMarker,
  TimelineItem,
  ToolActivity,
} from "../engine/pi-events";
import { formatEffort, type ModelSettings } from "../engine/pi-workspace-state";
import type { usePiWorkspace } from "../engine/use-pi-workspace";
import { Markdown } from "./lazy-markdown";
import { MessageMeta } from "./message-meta";
import { activityEnd } from "./reply-stats";
import { SubagentGroup } from "./subagent-group";
import { ToolGroup } from "./tool-calls";
import { PendingSteers, UserMessage } from "./user-message";

type Segment =
  | { kind: "text"; id: string; text: string }
  | { kind: "progress"; id: string; text: string }
  | { kind: "tools" | "subagents"; id: string; items: ToolActivity[] }
  | { kind: "answers"; id: string; item: ToolActivity };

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
  let runs = new Map<string, { items: ToolActivity[]; index: number }>();
  let since: number | undefined;
  for (const item of items) {
    if (item.kind === "message" && item.role === "user") {
      blocks.push({ kind: "user", message: item });
      runs = new Map();
      since = item.sentAt;
      continue;
    }
    if (item.kind === "compaction") {
      const previous = blocks.at(-1);
      if (previous?.kind === "assistant") since = previous.lastAt ?? since;
      blocks.push({ kind: "compaction", marker: item });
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
    const last = block.segments.at(-1);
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
      const kind = item.name === "subagent" ? "subagents" : "tools";
      const runId =
        kind === "subagents"
          ? (item.subagent?.id ??
            (typeof item.args?.id === "string" ? item.args.id : undefined))
          : undefined;
      const earlier = runId ? runs.get(runId) : undefined;
      if (earlier) {
        // The latest call carries the whole transcript; keep the first task.
        const first = earlier.items[earlier.index];
        earlier.items[earlier.index] = {
          ...item,
          args: first?.args ?? item.args,
        };
        continue;
      }
      let segmentItems: ToolActivity[];
      if (last?.kind === kind) {
        last.items.push(item);
        segmentItems = last.items;
      } else {
        segmentItems = [item];
        block.segments.push({ kind, id: item.id, items: segmentItems });
      }
      if (runId)
        runs.set(runId, {
          items: segmentItems,
          index: segmentItems.length - 1,
        });
    }
  }
  return blocks;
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
}: {
  author: AssistantAuthor | null | undefined;
  segments: Segment[];
  liveText?: string | undefined;
  models: ModelSettings["models"] | undefined;
  stats?: Extract<Block, { kind: "assistant" }> | undefined;
}) {
  const start = stats?.since ?? stats?.firstAt;
  return (
    <article className="min-w-0 space-y-2 py-0.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <p className="text-[0.7rem] font-semibold wrap-anywhere text-primary">
          {authorLabel(author, models)}
        </p>
        {stats && (
          <MessageMeta
            sentAt={stats.firstAt}
            tokens={stats.tokens}
            durationMs={
              start !== undefined && stats.lastAt !== undefined
                ? stats.lastAt - start
                : undefined
            }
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
  connectButton,
  tour,
}: {
  state: ReturnType<typeof usePiWorkspace>["state"];
  liveText: string;
  emptyConversation: boolean;
  needsProvider: boolean;
  workspaceButton: ReactNode;
  newButton: ReactNode;
  connectButton: ReactNode;
  tour: ReactNode;
}) {
  const { operation, workspace, modelSettings, run } = state;
  const activity = !run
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
  const session = state.session?.setup ? null : state.session;
  const scroll = useRef<HTMLElement>(null);
  const scrollPositions = useRef(new Map<string, number>());
  const viewSession = useRef<string | null>(null);
  const sessionId = session?.id ?? null;
  const observeMessages = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    // Formatting can resize messages without re-rendering the transcript.
    const observer = new ResizeObserver(() => {
      const viewport = scroll.current;
      const current = viewSession.current;
      if (viewport && (!current || !scrollPositions.current.has(current)))
        viewport.scrollTop = viewport.scrollHeight;
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const blocks = toBlocks(state.items);
  useLayoutEffect(() => {
    const node = scroll.current;
    const position = sessionId
      ? scrollPositions.current.get(sessionId)
      : undefined;
    if (node && (position === undefined || viewSession.current !== sessionId)) {
      node.scrollTop = position ?? node.scrollHeight;
    }
    viewSession.current = sessionId;
  });
  return (
    <section
      ref={scroll}
      aria-label="Conversation transcript"
      className="min-h-0 flex-1 overflow-y-auto focus-visible:-outline-offset-2"
      onScroll={(event) => {
        const node = event.currentTarget;
        if (!sessionId) return;
        if (node.scrollHeight - node.scrollTop - node.clientHeight <= 80)
          scrollPositions.current.delete(sessionId);
        else scrollPositions.current.set(sessionId, node.scrollTop);
      }}
    >
      {operation === "restore" ? (
        <EmptyConversation title="Restoring workspace…">
          Reopening your last checkout.
        </EmptyConversation>
      ) : !workspace ? (
        <EmptyConversation
          title="Open a project folder"
          action={workspaceButton}
          tour={tour}
        >
          Choose a project folder for ARMETIQ. If it isn’t a Git repository,
          ARMETIQ will set one up.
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
            title="What are we building?"
            tour={tour}
            promptReady={session.ready}
          >
            Describe a task or ask about this project.
          </EmptyConversation>
        )
      ) : (
        <div
          ref={observeMessages}
          className="mx-auto max-w-3xl px-4 py-5 sm:px-6"
        >
          <div
            role="log"
            aria-label="Messages and tool activity"
            className="space-y-3"
          >
            {blocks.map((block, index) =>
              block.kind === "compaction" ? (
                <CompactionDivider
                  key={`compaction:${block.marker.id}`}
                  marker={block.marker}
                />
              ) : block.kind === "user" ? (
                <UserMessage
                  key={`user:${block.message.id}`}
                  message={block.message}
                />
              ) : (
                <AssistantReply
                  key={`reply:${block.id}`}
                  author={
                    block.author ??
                    (run &&
                    index === blocks.length - 1 &&
                    state.items
                      .slice(run.firstItem)
                      .some(({ id }) => id === block.id)
                      ? liveAuthor
                      : null)
                  }
                  segments={block.segments}
                  stats={block}
                  liveText={index === blocks.length - 1 ? liveText : undefined}
                  models={modelSettings?.models}
                />
              ),
            )}
            {(liveText || (run && liveAuthor)) &&
              blocks.at(-1)?.kind !== "assistant" && (
                <AssistantReply
                  author={liveAuthor}
                  segments={[]}
                  liveText={liveText}
                  models={modelSettings?.models}
                />
              )}
            <PendingSteers state={state} />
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
          </p>
        </div>
      )}
    </section>
  );
}
