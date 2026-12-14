import { ArrowDown } from "lucide-react";
import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { useToast } from "../components/ui/toast";
import type { ToolActivity } from "../engine/pi-events";
import { isStackReportPending } from "../engine/stack-execution";
import type { usePiWorkspace } from "../engine/use-pi-workspace";
import { AssistantReply, CompactionDivider } from "./assistant-reply";
import { canPersistConversation } from "./composer-policy";
import {
  readConversationSetting,
  writeConversationSetting,
} from "./conversation-storage";
import { EmptyConversation } from "./empty-conversation";
import { ImageViewerProvider } from "./image-viewer";
import type { MentionContext } from "./mention-editor";
import { readingKeys } from "./reading-keys";
import { formatDuration, idleAfter, useRunClock } from "./reply-stats";
import { SessionResume } from "./session-resume";
import { WorkerStatesProvider } from "./subagent-group";
import { lastUserSentAt, toBlocks } from "./transcript-blocks";
import {
  TranscriptControls,
  type TranscriptEntry,
  useBookmarks,
} from "./transcript-controls";
import { TranscriptMessage } from "./transcript-message";
import {
  type MentionCheckout,
  useMentionSessions,
} from "./use-mention-sessions";
import { useTranscriptHistory } from "./use-transcript-history";
import { PendingSteers, UserMessage } from "./user-message";

/** Live time since the agent last went idle, in the status line. */
function ThinkingTime({
  since,
  idleSince,
}: {
  since: number;
  idleSince?: number | undefined;
}) {
  const now = useRunClock(true) ?? since;
  return (
    <span className="tabular-nums">
      {formatDuration(Math.max(0, now - since))} elapsed
      {idleSince !== undefined && now - idleSince >= 90_000
        ? " · No new activity yet"
        : ""}
    </span>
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
  onDraft,
  onOpenFile,
  onEditSteer,
  onSendSteersNow,
}: {
  state: ReturnType<typeof usePiWorkspace>["state"];
  onDraft: (text: string, mode?: "replace" | "append") => void;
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
  const repoWorking =
    workspace?.stackName &&
    state.subagents.some(
      ({ repo, status }) =>
        repo && (status === "Running" || status === "Queued"),
    );
  const reportsPending =
    workspace?.stackName && state.subagents.some(isStackReportPending);
  const runningTool =
    run &&
    state.items
      .slice(run.firstItem)
      .filter(
        (item): item is ToolActivity =>
          item.kind === "tool" && item.status === "Running",
      )
      .at(-1);
  const activity = connecting
    ? "Connecting to Pi engine…"
    : !run
      ? ""
      : state.stopping
        ? "Stopping run…"
        : state.dialogs.length
          ? "Waiting for your answer"
          : repoWorking
            ? "Repository tasks are still working…"
            : reportsPending
              ? "Waiting for repository reports…"
              : runningTool
                ? runningTool.name === "check"
                  ? "Running a check…"
                  : runningTool.name === "subagent"
                    ? "Working with an agent…"
                    : `Running ${runningTool.name}…`
                : liveText
                  ? "Writing a reply…"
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
  const anchors = useMemo(() => readingKeys(blocks), [blocks]);
  const lastBlock = blocks.at(-1);
  const runningReply =
    run &&
    lastBlock?.kind === "assistant" &&
    state.items.slice(run.firstItem).some(({ id }) => id === lastBlock.id)
      ? anchors.at(-1)
      : undefined;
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
  const readingId = connecting ? null : (session?.id ?? null);
  const durable = Boolean(
    readingId && canPersistConversation(workspace, session),
  );
  const entries = useMemo(
    () =>
      blocks.map((block, index): TranscriptEntry => {
        const id = anchors[index] ?? `${block.kind}:${index}`;
        if (block.kind === "compaction")
          return {
            id,
            index,
            kind: block.kind,
            text: "",
          };
        if (block.kind === "user")
          return {
            id,
            index,
            kind: block.kind,
            text: block.message.text,
          };
        return {
          id,
          index,
          kind: block.kind,
          text: block.segments
            .flatMap((segment) => {
              if (segment.kind === "text" || segment.kind === "progress")
                return [segment.text];
              if (segment.kind === "answers")
                return (
                  segment.item.answers?.flatMap(({ question, answer }) => [
                    question,
                    answer,
                  ]) ?? []
                );
              if (segment.kind === "subagents")
                return segment.items.map((item) =>
                  item.kind === "subagent-report"
                    ? item.text
                    : `${item.name} ${item.output ?? ""}`,
                );
              if (segment.kind === "tools")
                return segment.items.map(
                  (item) => `${item.name} ${item.output ?? ""}`,
                );
              return [];
            })
            .join("\n\n"),
        };
      }),
    [blocks, anchors],
  );
  const ids = useMemo(() => entries.map(({ id }) => id), [entries]);
  const replyIds = useMemo(
    () =>
      entries.filter(({ kind }) => kind === "assistant").map(({ id }) => id),
    [entries],
  );
  const {
    scroll,
    log,
    observeMessages,
    firstBlock,
    reveal,
    showOlder,
    rememberPosition,
    jumpLatest,
    following,
    unread,
    currentAnchor,
  } = useTranscriptHistory(readingId, durable, ids, replyIds);
  const bookmarks = useBookmarks(readingId, durable);
  const [showTimestamps, setShowTimestamps] = useState(
    () => readConversationSetting("timestamps") === true,
  );
  const [toolEpoch, setToolEpoch] = useState(0);
  const [shownMessage, setShownMessage] = useState<{
    session: string | null;
    id: string;
  }>();
  const [draftOffer, setDraftOffer] = useState<{
    session: string | null;
    text: string;
  }>();
  const [selection, setSelection] = useState<{
    text: string;
    itemId: string;
    sessionId: string | null;
  }>();
  const canDraft = Boolean(
    session?.ready &&
      session.connected &&
      !operation &&
      !state.providerAuth &&
      !state.dialogs.length,
  );

  function stageDraft(text: string) {
    if (state.draft.trim() && state.draft !== text) {
      setDraftOffer({ session: readingId, text });
    } else {
      onDraft(text, "replace");
    }
  }

  const captureSelection = useEffectEvent(() => {
    const picked = window.getSelection();
    const text = picked?.toString().trim();
    const start = picked?.anchorNode;
    const end = picked?.focusNode;
    const message = (
      start instanceof HTMLElement ? start : start?.parentElement
    )?.closest<HTMLElement>("[data-message]");
    setSelection(
      text &&
        message?.dataset.message &&
        end &&
        message.contains(end) &&
        log.current?.contains(message)
        ? { text, itemId: message.dataset.message, sessionId: readingId }
        : undefined,
    );
  });
  useEffect(() => {
    document.addEventListener("selectionchange", captureSelection);
    return () =>
      document.removeEventListener("selectionchange", captureSelection);
  }, []);
  return (
    <section
      ref={scroll}
      aria-label="Conversation transcript"
      className="min-h-0 flex-1 overflow-y-auto [overflow-anchor:none] focus-visible:-outline-offset-2"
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
          <WorkerStatesProvider items={state.items}>
            {readingId && (
              <div
                className="sticky top-0 z-10 mx-auto max-w-3xl px-4 sm:px-6"
                data-transcript-controls
              >
                <TranscriptControls
                  key={readingId}
                  entries={entries}
                  bookmarks={bookmarks.ids}
                  reveal={(entry, focus) => {
                    setShownMessage({ session: readingId, id: entry.id });
                    reveal(entry.index, entry.id, true, focus);
                  }}
                  currentAnchor={currentAnchor}
                  runningReply={runningReply}
                  jumpLatest={jumpLatest}
                  showTimestamps={showTimestamps}
                  toggleTimestamps={() => {
                    setShowTimestamps(!showTimestamps);
                    writeConversationSetting("timestamps", !showTimestamps);
                  }}
                  collapseTools={() => setToolEpoch(toolEpoch + 1)}
                >
                  {!following && (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      className="shrink-0"
                      aria-label={`Jump to latest${unread.length > 0 ? `, ${unread.length} new` : ""}`}
                      aria-keyshortcuts="Control+End"
                      onClick={jumpLatest}
                    >
                      <ArrowDown aria-hidden="true" />
                      <span className="hidden @md:inline">Jump to latest</span>
                      {unread.length > 0 && (
                        <>
                          <span className="@md:hidden">{unread.length}</span>
                          <span className="hidden @md:inline">
                            · {unread.length} new
                          </span>
                        </>
                      )}
                    </Button>
                  )}
                </TranscriptControls>
                {selection?.sessionId === readingId && canDraft && (
                  <div className="flex flex-wrap gap-1 bg-background px-1 py-1">
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onPointerDown={(event) => event.preventDefault()}
                      onClick={() => {
                        onDraft(
                          selection.text
                            .split("\n")
                            .map((line) => `> ${line}`)
                            .join("\n"),
                          "append",
                        );
                        setSelection(undefined);
                      }}
                    >
                      Quote selection
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onPointerDown={(event) => event.preventDefault()}
                      onClick={() => {
                        window.dispatchEvent(
                          new CustomEvent("armetiq:todo-selection", {
                            detail: selection,
                          }),
                        );
                        setSelection(undefined);
                      }}
                    >
                      Create to-do
                    </Button>
                  </div>
                )}
                {draftOffer?.session === readingId && (
                  <div className="flex flex-wrap items-center gap-1 bg-background px-1 py-1 text-xs">
                    <span>
                      Replace your current draft text? Attachments stay.
                    </span>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => {
                        onDraft(draftOffer.text, "replace");
                        setDraftOffer(undefined);
                      }}
                    >
                      Replace draft
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => setDraftOffer(undefined)}
                    >
                      Keep draft
                    </Button>
                  </div>
                )}
              </div>
            )}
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
                {blocks.slice(firstBlock).map((block, index) => {
                  const entry = entries[firstBlock + index];
                  if (!entry) return null;
                  const replyText =
                    block.kind === "assistant"
                      ? block.segments
                          .flatMap((segment) =>
                            segment.kind === "text" ? [segment.text] : [],
                          )
                          .join("\n\n")
                      : entry.text;
                  const last = firstBlock + index === blocks.length - 1;
                  const running = Boolean(
                    run &&
                      last &&
                      block.kind === "assistant" &&
                      state.items
                        .slice(run.firstItem)
                        .some(({ id }) => id === block.id),
                  );
                  return (
                    <TranscriptMessage
                      key={entry.id}
                      id={entry.id}
                      kind={entry.kind}
                      showTimestamps={showTimestamps}
                      text={replyText}
                      searchTarget={
                        shownMessage?.session === readingId &&
                        shownMessage.id === entry.id
                      }
                      bookmarked={bookmarks.ids.includes(entry.id)}
                      toggleBookmark={() => bookmarks.toggle(entry.id)}
                      onDraft={canDraft ? stageDraft : undefined}
                      running={running}
                    >
                      {unread[0] === entry.id && (
                        <p className="my-2 border-b border-primary pb-1 text-xs text-primary">
                          New replies
                        </p>
                      )}
                      {block.kind === "compaction" ? (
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
                          author={block.author ?? (running ? liveAuthor : null)}
                          segments={block.segments}
                          stats={block}
                          running={running}
                          liveText={last ? liveText : undefined}
                          models={modelSettings?.models}
                          root={workspace?.root}
                          toolEpoch={toolEpoch}
                        />
                      )}
                    </TranscriptMessage>
                  );
                })}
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
                {session?.resumed && !connecting && workspace && (
                  <SessionResume
                    key={session.id}
                    running={Boolean(run)}
                    latestInView={following}
                    items={state.items}
                    workers={state.subagents}
                    checkout={workspace.root}
                    onDraft={
                      state.providerAuth ||
                      !session.ready ||
                      !session.connected ||
                      operation
                        ? undefined
                        : onDraft
                    }
                    onJump={(id) => {
                      for (const [index, block] of blocks.entries()) {
                        if (block.kind !== "assistant") continue;
                        const target = block.segments.find(
                          (segment) =>
                            segment.id === id ||
                            (segment.kind === "subagents" &&
                              segment.items.some((item) => item.id === id)),
                        );
                        if (target) {
                          reveal(index, target.id);
                          return;
                        }
                      }
                    }}
                  />
                )}
                <PendingSteers
                  state={state}
                  mentions={mentions}
                  onEdit={onEditSteer}
                  onSendNow={onSendSteersNow}
                />
              </div>
              {activity && (
                <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <p role="status" className="flex items-center gap-2">
                    {activity === "Thinking…" && (
                      <span
                        aria-hidden="true"
                        className="size-1.5 rounded-full bg-primary motion-safe:animate-pulse"
                      />
                    )}
                    {activity}
                  </p>
                  {run &&
                    (lastUserSentAt(blocks) ?? state.lastUserMessageAt) > 0 && (
                      <ThinkingTime
                        since={
                          lastUserSentAt(blocks) ?? state.lastUserMessageAt
                        }
                        idleSince={
                          activity === "Thinking…" ? thinkingSince : undefined
                        }
                      />
                    )}
                </div>
              )}
            </div>
          </WorkerStatesProvider>
        </ImageViewerProvider>
      )}
    </section>
  );
}
