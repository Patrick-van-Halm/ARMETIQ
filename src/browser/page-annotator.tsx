import { Trash2, X } from "lucide-react";
import { type PointerEvent, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { BrowserCapture, InspectBox } from "./browser-client";
import { MARK_COLOR, type PageAnnotations } from "./page-annotations";

const PIN = 16;
type Point = { x: number; y: number };

const boxFrom = (a: Point, b: Point) => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  width: Math.abs(a.x - b.x),
  height: Math.abs(a.y - b.y),
});

function Badge({ label }: { label: string }) {
  return (
    <span
      className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-sm px-1 text-xs font-semibold text-white"
      style={{ backgroundColor: MARK_COLOR }}
    >
      {label}
    </span>
  );
}

/** Fits the page into its container without enlarging it. */
function useFitScale(shot: BrowserCapture) {
  const frame = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const observer = new ResizeObserver(() =>
      setScale(
        Math.min(
          1,
          element.clientWidth / shot.width,
          element.clientHeight / shot.height,
        ),
      ),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [shot]);
  return { frame, scale };
}

/** The frozen page: drag to mark an area, or click to drop a pin. Boxes are in page pixels. */
function MarkSurface({
  shot,
  scale,
  boxes,
  onMark,
}: {
  shot: BrowserCapture;
  scale: number;
  boxes: InspectBox[];
  onMark: (box: InspectBox) => void;
}) {
  const surface = useRef<HTMLDivElement>(null);
  const start = useRef<Point | null>(null);
  const [draft, setDraft] = useState<InspectBox | null>(null);
  const at = (event: PointerEvent<HTMLElement>) => {
    const rect = surface.current?.getBoundingClientRect();
    const clamp = (value: number, max: number) =>
      Math.min(Math.max(value, 0), max);
    return {
      x: clamp((event.clientX - (rect?.left ?? 0)) / scale, shot.width),
      y: clamp((event.clientY - (rect?.top ?? 0)) / scale, shot.height),
    };
  };
  const cancel = () => {
    start.current = null;
    setDraft(null);
  };
  const shown = [
    ...boxes.map((box, index) => ({ key: index, box, label: index + 1 })),
    ...(draft ? [{ key: -1, box: draft, label: 0 }] : []),
  ];

  return (
    <div
      ref={surface}
      role="img"
      aria-label={`Screenshot of ${shot.title || shot.url} with ${boxes.length} marks`}
      className="relative cursor-crosshair touch-none select-none"
      style={{ width: shot.width * scale, height: shot.height * scale }}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        start.current = at(event);
        setDraft({ ...start.current, width: 0, height: 0 });
      }}
      onPointerMove={(event) => {
        if (start.current) setDraft(boxFrom(start.current, at(event)));
      }}
      onPointerUp={(event) => {
        const from = start.current;
        cancel();
        if (!from) return;
        const box = boxFrom(from, at(event));
        onMark(
          box.width < 6 && box.height < 6
            ? {
                x: Math.max(0, from.x - PIN / 2),
                y: Math.max(0, from.y - PIN / 2),
                width: PIN,
                height: PIN,
              }
            : box,
        );
      }}
      onPointerCancel={cancel}
    >
      <img
        src={shot.image}
        alt=""
        draggable={false}
        width={shot.width * scale}
        height={shot.height * scale}
        className="pointer-events-none block max-w-none"
      />
      {shown.map(({ key, box, label }) => (
        <div
          key={key}
          aria-hidden="true"
          className="pointer-events-none absolute border-2"
          style={{
            left: box.x * scale,
            top: box.y * scale,
            width: box.width * scale,
            height: box.height * scale,
            borderColor: MARK_COLOR,
            backgroundColor: `${MARK_COLOR}1a`,
          }}
        >
          {label > 0 && (
            <span className="absolute -top-5 -left-0.5">
              <Badge label={String(label)} />
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

/** The marks with their elements and notes. */
function MarkList({
  marks,
  focusId,
}: {
  marks: PageAnnotations;
  focusId: number | null;
}) {
  const { annotations } = marks;
  useEffect(() => {
    if (focusId !== null)
      document.getElementById(`mark-note-${focusId}`)?.focus();
  }, [focusId]);
  return (
    <aside
      aria-label="Marks"
      className="flex min-h-0 shrink-0 flex-col border-border @3xl:w-72 @3xl:border-l @max-3xl:max-h-48 @max-3xl:border-t"
    >
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-3 text-xs">
        <span className="font-medium">
          {annotations.length
            ? `${annotations.length} ${annotations.length === 1 ? "mark" : "marks"}`
            : "No marks yet"}
        </span>
        {annotations.length > 0 && (
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto h-6 px-2 text-xs"
            onClick={() => {
              for (const { id } of annotations) marks.remove(id);
            }}
          >
            <Trash2 aria-hidden="true" /> Clear
          </Button>
        )}
      </div>
      <ol className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        {!annotations.length && (
          <li className="text-xs text-muted-foreground">
            Drag on the page to mark an area, or click to drop a pin. Each mark
            gets a number you can refer to in your message.
          </li>
        )}
        {annotations.map(({ id, note, element }, index) => (
          <li key={id} className="space-y-1.5">
            <div className="flex items-center gap-2 text-xs">
              <Badge label={String(index + 1)} />
              <span
                className="min-w-0 flex-1 truncate font-mono text-muted-foreground"
                title={element?.selector}
              >
                {element === undefined
                  ? "Finding element…"
                  : element
                    ? `<${element.tag}> ${element.selector}`
                    : "No element found"}
              </span>
              <Button
                size="icon-sm"
                variant="ghost"
                className="size-6"
                aria-label={`Remove mark ${index + 1}`}
                title="Remove mark"
                onClick={() => marks.remove(id)}
              >
                <X aria-hidden="true" />
              </Button>
            </div>
            <Textarea
              id={`mark-note-${id}`}
              aria-label={`Note for mark ${index + 1}`}
              placeholder="What should change here?"
              rows={2}
              className="min-h-0 resize-none text-xs"
              value={note}
              onChange={(event) =>
                marks.update(id, { note: event.target.value })
              }
            />
          </li>
        ))}
      </ol>
    </aside>
  );
}

/** The frozen page beside its list of marks. */
export function PageAnnotator({ marks }: { marks: PageAnnotations }) {
  return marks.shot && <Annotator marks={marks} shot={marks.shot} />;
}

function Annotator({
  marks,
  shot,
}: {
  marks: PageAnnotations;
  shot: BrowserCapture;
}) {
  const [focusId, setFocusId] = useState<number | null>(null);
  const { frame, scale } = useFitScale(shot);
  return (
    <div className="absolute inset-0 flex bg-background @max-3xl:flex-col">
      <div
        ref={frame}
        className="grid min-h-0 min-w-0 flex-1 place-items-center overflow-hidden bg-muted/30"
      >
        <MarkSurface
          shot={shot}
          scale={scale}
          boxes={marks.annotations.map(({ box }) => box)}
          onMark={(box) => setFocusId(marks.add(box))}
        />
      </div>
      <MarkList marks={marks} focusId={focusId} />
    </div>
  );
}
