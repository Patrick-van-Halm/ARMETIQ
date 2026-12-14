import { diffLines } from "diff";
import { ArrowDown, ArrowUp, Check, X } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ShortcutIconButton } from "@/components/ui/shortcut-icon-button";

type Cell = { number: number; text: string };
type Row = { before?: Cell; after?: Cell; same?: boolean };
type Hunk = { rows: Row[]; label: string };
type Layout = "unified" | "split";

function hunks(before: string, after: string): Hunk[] | undefined {
  const changes = diffLines(before, after, {
    timeout: 125,
    maxEditLength: 3000,
  });
  if (!changes) return undefined;
  const out: Hunk[] = [];
  let rows: Row[] = [];
  let oldNumber = 1;
  let newNumber = 1;
  let changed = false;
  const flush = () => {
    if (changed) {
      const old = rows.find((row) => row.before)?.before?.number ?? oldNumber;
      const next = rows.find((row) => row.after)?.after?.number ?? newNumber;
      out.push({ rows, label: `−${old}  +${next}` });
    }
    changed = false;
    rows = [];
  };
  const lines = (text: string) => text.replace(/\n$/, "").split("\n");
  for (let i = 0; i < changes.length; i++) {
    const part = changes[i];
    if (!part) continue;
    if (part.removed || part.added) {
      changed = true;
      const removed = part.removed ? lines(part.value) : [];
      const next = changes[i + 1];
      const added = part.added
        ? lines(part.value)
        : next?.added
          ? lines(next.value)
          : [];
      if (part.removed && next?.added) i++;
      for (let j = 0; j < Math.max(removed.length, added.length); j++) {
        const old = removed[j];
        const latest = added[j];
        rows.push({
          ...(old === undefined
            ? {}
            : { before: { number: oldNumber++, text: old } }),
          ...(latest === undefined
            ? {}
            : { after: { number: newNumber++, text: latest } }),
        });
      }
      continue;
    }
    const context = lines(part.value);
    const addContext = (text: string) =>
      rows.push({
        same: true,
        before: { number: oldNumber++, text },
        after: { number: newNumber++, text },
      });
    if (context.length > 6 || !changed || i === changes.length - 1) {
      const lead = changed ? Math.min(3, context.length) : 0;
      const tail =
        i === changes.length - 1 ? 0 : Math.min(3, context.length - lead);
      context.slice(0, lead).forEach(addContext);
      flush();
      const skipped = context.length - lead - tail;
      oldNumber += skipped;
      newNumber += skipped;
      if (tail) context.slice(-tail).forEach(addContext);
    } else {
      context.forEach(addContext);
    }
  }
  flush();
  return out;
}

function DiffCell({
  cell,
  number,
  sign,
}: {
  cell: Cell | undefined;
  number: number | undefined;
  sign: string;
}) {
  const tint =
    sign === "+" ? "bg-success/10" : sign === "−" ? "bg-destructive/10" : "";
  return (
    <div
      className={`flex min-w-0 items-start font-mono text-xs leading-5 ${tint}`}
    >
      <span className="w-10 shrink-0 pr-1 text-right text-muted-foreground select-none">
        {number}
      </span>
      <span className="w-5 shrink-0 text-center text-muted-foreground select-none">
        {sign}
      </span>
      <code className="min-w-0 flex-1 whitespace-pre-wrap break-all">
        {cell?.text || " "}
      </code>
    </div>
  );
}

function DiffRow({ row, layout }: { row: Row; layout: Layout }) {
  if (layout === "split")
    return (
      <div className="grid grid-cols-2 divide-x divide-border">
        <DiffCell
          cell={row.before}
          number={row.before?.number}
          sign={row.before && !row.same ? "−" : ""}
        />
        <DiffCell
          cell={row.after}
          number={row.after?.number}
          sign={row.after && !row.same ? "+" : ""}
        />
      </div>
    );
  return row.same ? (
    <DiffCell cell={row.after} number={row.after?.number} sign="" />
  ) : (
    <>
      {row.before && (
        <DiffCell cell={row.before} number={row.before.number} sign="−" />
      )}
      {row.after && (
        <DiffCell cell={row.after} number={row.after.number} sign="+" />
      )}
    </>
  );
}

export function FileDiffView({
  before,
  after,
  beforeLabel,
  afterLabel,
  onClose,
}: {
  before: string;
  after: string;
  beforeLabel: string;
  afterLabel: string;
  onClose: () => void;
}) {
  const changes = useMemo(() => hunks(before, after), [before, after]);
  const [layout, setLayout] = useState<Layout>("unified");
  const [review, setReview] = useState<{
    changes: typeof changes;
    marks: Set<number>;
  }>();
  const [current, setCurrent] = useState<{
    changes: typeof changes;
    index: number;
  }>();
  const list = useRef<HTMLDivElement>(null);
  const marks = review?.changes === changes ? review?.marks : undefined;
  const index = current?.changes === changes ? (current?.index ?? -1) : -1;
  const go = (direction: 1 | -1) => {
    if (!changes?.length) return;
    const target =
      index < 0 && direction < 0
        ? changes.length - 1
        : (index + direction + changes.length) % changes.length;
    setCurrent({ changes, index: target });
    list.current
      ?.querySelector(`[data-change="${target}"]`)
      ?.scrollIntoView({ block: "start" });
  };
  return (
    // aislop-ignore-next-line jsx-a11y/no-noninteractive-element-interactions -- F7 delegates to the comparison from any focused control; the section itself is not interactive.
    <section
      aria-label="File differences"
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(event) => {
        if (event.key !== "F7") return;
        event.preventDefault();
        event.stopPropagation();
        go(event.shiftKey ? -1 : 1);
      }}
    >
      <div className="flex flex-wrap items-center gap-1 border-b border-border p-1.5">
        <Button
          size="sm"
          variant={layout === "unified" ? "secondary" : "ghost"}
          aria-pressed={layout === "unified"}
          onClick={() => setLayout("unified")}
        >
          Unified
        </Button>
        <Button
          size="sm"
          variant={layout === "split" ? "secondary" : "ghost"}
          aria-pressed={layout === "split"}
          onClick={() => setLayout("split")}
        >
          Split
        </Button>
        <span className="flex-1" />
        <span className="text-xs text-muted-foreground">
          {marks?.size ?? 0}/{changes?.length ?? 0} reviewed
        </span>
        <ShortcutIconButton
          label="Previous change"
          shortcut="Shift+F7"
          aria-keyshortcuts="Shift+F7"
          disabled={!changes?.length}
          onClick={() => go(-1)}
        >
          <ArrowUp aria-hidden="true" />
        </ShortcutIconButton>
        <ShortcutIconButton
          label="Next change"
          shortcut="F7"
          aria-keyshortcuts="F7"
          disabled={!changes?.length}
          onClick={() => go(1)}
        >
          <ArrowDown aria-hidden="true" />
        </ShortcutIconButton>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Close comparison"
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-2 border-b border-border px-3 py-1 text-xs text-muted-foreground">
        <span>Before: {beforeLabel}</span>
        <span>After: {afterLabel}</span>
      </div>
      <div ref={list} className="min-h-0 flex-1 overflow-auto">
        {!changes || changes.length === 0 ? (
          <p role="status" className="p-3 text-sm text-muted-foreground">
            {changes
              ? "No differences."
              : "These versions are too different to compare here."}
          </p>
        ) : (
          changes.map((hunk, hunkIndex) => (
            <div
              key={hunk.label}
              data-change={hunkIndex}
              className="border-b border-border"
            >
              <div
                className={`flex h-8 items-center justify-between border-b border-border px-2 ${index === hunkIndex ? "bg-primary/10" : "bg-muted/40"}`}
              >
                <span className="font-mono text-xs text-muted-foreground">
                  Change {hunkIndex + 1} · {hunk.label}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-pressed={marks?.has(hunkIndex) ?? false}
                  onClick={() => {
                    const next = new Set(marks);
                    if (next.has(hunkIndex)) next.delete(hunkIndex);
                    else next.add(hunkIndex);
                    setReview({ changes, marks: next });
                  }}
                >
                  {marks?.has(hunkIndex) && <Check aria-hidden="true" />}
                  {marks?.has(hunkIndex) ? "Reviewed" : "Mark reviewed"}
                </Button>
              </div>
              {hunk.rows.map((row) => (
                <DiffRow
                  key={`${row.before?.number}:${row.after?.number}`}
                  row={row}
                  layout={layout}
                />
              ))}
            </div>
          ))
        )}
      </div>
    </section>
  );
}
