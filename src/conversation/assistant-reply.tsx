import { ListCollapse } from "lucide-react";
import { useMemo } from "react";
import { useToast } from "../components/ui/toast";
import type {
  AssistantAuthor,
  CompactionMarker,
  ToolActivity,
} from "../engine/pi-events";
import { formatEffort, type ModelSettings } from "../engine/pi-workspace-state";
import { openFileLink } from "../workspace/files/file-links";
import { ChangeSummary } from "../workspace/files/git-changes";
import { Markdown } from "./lazy-markdown";
import { MessageMeta } from "./message-meta";
import { replyActivity } from "./reply-changes";
import { checkVerdict, ReplyChecks } from "./reply-checks";
import { formatDuration } from "./reply-stats";
import { SubagentGroup } from "./subagent-group";
import { ToolGroup } from "./tool-calls";
import type { Block, Segment } from "./transcript-blocks";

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

export function CompactionDivider({ marker }: { marker: CompactionMarker }) {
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

export function AssistantReply({
  author,
  segments,
  liveText,
  models,
  stats,
  running = false,
  runningSince,
  root,
  toolEpoch = 0,
}: {
  /** Workspace root, so changed files show relative paths. */
  root?: string | undefined;
  toolEpoch?: number;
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
  const { files, checks, lastEdit, failed, interrupted } = useMemo(() => {
    const calls = segments.flatMap((segment): ToolActivity[] => {
      if (segment.kind === "tools") return segment.items;
      if (segment.kind === "subagents")
        return segment.items.filter(
          (item): item is ToolActivity => item.kind === "tool",
        );
      return [];
    });
    const nested = (items: ToolActivity[]): ToolActivity[] =>
      items.flatMap((item) => [item, ...nested(item.children ?? [])]);
    const all = nested(calls);
    return {
      ...replyActivity(calls, root),
      failed: all.filter(
        (item) =>
          item.status === "Failed" ||
          (item.name === "check" && checkVerdict(item) === "Failed"),
      ).length,
      interrupted: all.filter(({ status }) => status === "Interrupted").length,
    };
  }, [segments, root]);
  return (
    <article className="group/message min-w-0 space-y-2 py-0.5">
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
          <div key={segment.id} data-activity={segment.id} data-reply-copy>
            <Markdown text={segment.text} />
          </div>
        ) : segment.kind === "progress" ? (
          <div
            key={segment.id}
            data-activity={segment.id}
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
          <div key={segment.id} data-activity={segment.id}>
            <SubagentGroup items={segment.items} />
          </div>
        ) : (
          <ToolGroup key={`${segment.id}:${toolEpoch}`} items={segment.items} />
        ),
      )}
      {liveText && (
        <div aria-live="off">
          <Markdown text={liveText} />
        </div>
      )}
      {!running && files.length + checks.length + failed + interrupted > 0 && (
        <p className="text-xs text-muted-foreground opacity-0 transition-opacity group-focus-within/message:opacity-100 group-hover/message:opacity-100 motion-reduce:transition-none">
          {[
            files.length
              ? `${files.length} ${files.length === 1 ? "file" : "files"} changed`
              : "",
            checks.length
              ? `${checks.length} ${checks.length === 1 ? "check" : "checks"} recorded`
              : "",
            failed ? `${failed} failed` : "",
            interrupted ? `${interrupted} interrupted` : "",
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      )}
      {!running && (
        <ReplyChecks
          checks={checks}
          lastEdit={lastEdit}
          edited={files.length > 0}
          root={root}
        />
      )}
      <ChangeSummary
        reply
        files={files}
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
