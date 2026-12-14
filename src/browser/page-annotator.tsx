import {
  ArrowUpRight,
  Circle,
  MapPin,
  Pencil,
  Redo2,
  Square,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import {
  type PointerEvent,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { ExtendingText } from "@/components/ui/extending-text";
import { HoverCard } from "@/components/ui/hover-card";
import { Textarea } from "@/components/ui/textarea";
import { isDialogOpen } from "@/lib/modal";
import {
  type DrawPoint,
  type DrawTool,
  drawingPath,
  type MarkDrawing,
  makeDrawing,
} from "./annotation-drawing";
import type { BrowserCapture } from "./browser-client";
import { MARK_COLOR, type PageAnnotations } from "./page-annotations";

const tools = [
  { id: "pin", key: "1", label: "Pin", Icon: MapPin },
  { id: "rectangle", key: "2", label: "Rectangle", Icon: Square },
  { id: "ellipse", key: "3", label: "Ellipse", Icon: Circle },
  { id: "arrow", key: "4", label: "Arrow", Icon: ArrowUpRight },
  { id: "pen", key: "5", label: "Freehand", Icon: Pencil },
] satisfies { id: DrawTool; key: string; label: string; Icon: typeof MapPin }[];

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

/** Draw in page pixels, independent of how much the screenshot is scaled. */
function MarkSurface({
  shot,
  scale,
  annotations,
  tool,
  onMark,
}: {
  shot: BrowserCapture;
  scale: number;
  annotations: PageAnnotations["annotations"];
  tool: DrawTool;
  onMark: (drawing: MarkDrawing) => void;
}) {
  const gesture = useRef<{
    pointerId: number;
    tool: DrawTool;
    points: DrawPoint[];
  } | null>(null);
  const [draft, setDraft] = useState<MarkDrawing | null>(null);

  function at(event: PointerEvent<HTMLDivElement>): DrawPoint {
    const rect = event.currentTarget.getBoundingClientRect();
    const clamp = (value: number, max: number) =>
      Math.min(Math.max(value, 0), max);
    return {
      x: clamp((event.clientX - rect.left) / scale, shot.width),
      y: clamp((event.clientY - rect.top) / scale, shot.height),
    };
  }

  function cancel() {
    gesture.current = null;
    setDraft(null);
  }

  function update(event: PointerEvent<HTMLDivElement>) {
    const active = gesture.current;
    if (active?.pointerId !== event.pointerId) return null;
    const point = at(event);
    const first = active.points[0];
    if (!first) return null;
    if (active.tool === "pen") {
      const last = active.points.at(-1);
      if (last && Math.hypot(point.x - last.x, point.y - last.y) >= 1) {
        // Keep long strokes bounded while keeping their whole path.
        const points =
          active.points.length >= 512
            ? active.points.filter((_, index) => index % 2 === 0)
            : active.points;
        active.points = [...points, point];
      }
    } else {
      active.points = [first, point];
    }
    return makeDrawing(active.tool, active.points, shot);
  }

  return (
    <div
      role="img"
      aria-label={`Screenshot of ${shot.title || shot.url} with ${annotations.length} marks`}
      className="relative cursor-crosshair touch-none select-none"
      style={{ width: shot.width * scale, height: shot.height * scale }}
      onPointerDown={(event) => {
        if (event.button !== 0 || gesture.current || scale <= 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        const points = [at(event)];
        gesture.current = { pointerId: event.pointerId, tool, points };
        setDraft(makeDrawing(tool, points, shot));
      }}
      onPointerMove={(event) => {
        const drawing = update(event);
        if (drawing) setDraft(drawing);
      }}
      onPointerUp={(event) => {
        const drawing = update(event);
        if (!drawing) return;
        cancel();
        onMark(drawing);
      }}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
    >
      <img
        src={shot.image}
        alt=""
        draggable={false}
        width={shot.width * scale}
        height={shot.height * scale}
        className="pointer-events-none block max-w-none"
      />
      <svg
        aria-hidden="true"
        viewBox={`0 0 ${shot.width} ${shot.height}`}
        className="pointer-events-none absolute inset-0 size-full"
        fill="none"
        stroke={MARK_COLOR}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {annotations.map(({ id, drawing }) => (
          <path
            key={id}
            d={drawingPath(drawing)}
            vectorEffect="non-scaling-stroke"
          />
        ))}
        {draft && (
          <path d={drawingPath(draft)} vectorEffect="non-scaling-stroke" />
        )}
      </svg>
      {annotations.map(({ id, drawing: { box } }, index) => (
        <span
          key={id}
          aria-hidden="true"
          className="pointer-events-none absolute"
          style={{
            left: Math.max(0, Math.min(box.x * scale, shot.width * scale - 24)),
            top: Math.max(0, box.y * scale - 20),
          }}
        >
          <Badge label={String(index + 1)} />
        </span>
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
            Choose a drawing tool, then mark the screenshot. Send your marks
            from the chat composer.
          </li>
        )}
        {annotations.map(({ id, note, element }, index) => (
          <li key={id} className="space-y-1.5">
            <div className="flex items-center gap-2 text-xs">
              <Badge label={String(index + 1)} />
              <ExtendingText className="flex-1 font-mono text-muted-foreground">
                {element === undefined
                  ? "Finding element…"
                  : element
                    ? `<${element.tag}> ${element.selector}`
                    : "No element found"}
              </ExtendingText>
              <HoverCard content={"Remove mark"} align="end">
                <Button
                  size="icon-sm"
                  variant="ghost"
                  className="relative size-6"
                  aria-label={`Remove mark ${index + 1}`}
                  onClick={() => marks.remove(id)}
                >
                  <X aria-hidden="true" />
                </Button>
              </HoverCard>
            </div>
            <Textarea
              id={`mark-note-${id}`}
              aria-label={`Note for mark ${index + 1}`}
              placeholder="What should change here?"
              rows={2}
              className="min-h-0 resize-none text-xs"
              value={note}
              onChange={(event) => marks.updateNote(id, event.target.value)}
              onBlur={marks.finishNote}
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
  const [tool, setTool] = useState<DrawTool>("rectangle");
  const { frame, scale } = useFitScale(shot);
  const historyShortcut = useEffectEvent((event: KeyboardEvent) => {
    const key = event.key.toLowerCase();
    if (!event.ctrlKey || event.metaKey || (key !== "z" && key !== "y")) return;
    event.preventDefault();
    if (event.shiftKey || key === "y") marks.redo();
    else marks.undo();
  });
  useEffect(() => {
    function choose(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.altKey ||
        isDialogOpen() ||
        (event.target instanceof HTMLElement &&
          event.target.closest("input, textarea, select, [contenteditable]"))
      )
        return;
      historyShortcut(event);
      if (event.ctrlKey || event.metaKey || event.shiftKey) return;
      const choice = tools.find(({ key }) => key === event.key);
      if (choice) {
        event.preventDefault();
        setTool(choice.id);
      }
    }
    window.addEventListener("keydown", choose);
    return () => window.removeEventListener("keydown", choose);
  }, []);
  return (
    <div className="absolute inset-0 flex flex-col bg-background">
      <fieldset
        aria-label="Drawing tools"
        className="flex min-h-9 shrink-0 flex-wrap items-center gap-1 border-b border-border px-2 py-1"
      >
        {tools.map(({ id, key, label, Icon }) => (
          <HoverCard
            key={id}
            content={
              <>
                {label}{" "}
                <span className="font-normal text-muted-foreground">{key}</span>
              </>
            }
            align="start"
          >
            <Button
              size="icon-sm"
              type="button"
              variant={tool === id ? "secondary" : "ghost"}
              aria-label={label}
              aria-pressed={tool === id}
              aria-keyshortcuts={key}
              className="relative"
              onClick={() => setTool(id)}
            >
              <Icon aria-hidden="true" />
            </Button>
          </HoverCard>
        ))}
        <span className="px-1 text-xs text-muted-foreground">
          {tools.find(({ id }) => id === tool)?.label}
        </span>
        <HoverCard
          content={
            <>
              Undo{" "}
              <span className="font-normal text-muted-foreground">Ctrl+Z</span>
            </>
          }
          align="end"
        >
          <Button
            size="icon-sm"
            variant="ghost"
            className="ml-auto relative"
            aria-label="Undo mark change"
            aria-keyshortcuts="Control+Z"
            disabled={!marks.canUndo}
            onClick={marks.undo}
          >
            <Undo2 aria-hidden="true" />
          </Button>
        </HoverCard>
        <HoverCard
          content={
            <>
              Redo{" "}
              <span className="font-normal text-muted-foreground">
                Ctrl+Shift+Z
              </span>
            </>
          }
          align="end"
        >
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Redo mark change"
            aria-keyshortcuts="Control+Shift+Z Control+Y"
            className="relative"
            disabled={!marks.canRedo}
            onClick={marks.redo}
          >
            <Redo2 aria-hidden="true" />
          </Button>
        </HoverCard>
      </fieldset>
      <div className="flex min-h-0 flex-1 @max-3xl:flex-col">
        <div
          ref={frame}
          className="grid min-h-0 min-w-0 flex-1 place-items-center overflow-hidden bg-muted/30"
        >
          <MarkSurface
            shot={shot}
            scale={scale}
            annotations={marks.annotations}
            tool={tool}
            onMark={(drawing) => setFocusId(marks.add(drawing))}
          />
        </div>
        <MarkList marks={marks} focusId={focusId} />
      </div>
    </div>
  );
}
