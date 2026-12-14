import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { formatDiscussContext } from "../conversation/discuss-context";
import { type ChatImage, MAX_IMAGE_DATA } from "../engine/chat-image";
import type { GraphContextItem } from "../workspace/code-graph/graph-context";
import { drawingPath, type MarkDrawing } from "./annotation-drawing";
import {
  moveAnnotationHistory,
  newAnnotationHistory,
  recordAnnotationChange,
} from "./annotation-history";
import {
  type BrowserCapture,
  captureBrowser,
  type InspectBox,
  type InspectedElement,
  inspectBrowser,
} from "./browser-client";

export type Annotation = {
  id: number;
  drawing: MarkDrawing;
  note: string;
  /** `undefined` while the element under the mark is being looked up. */
  element: InspectedElement | null | undefined;
};

/** Marks drawn on the screenshot and on the copy sent to the agent. */
export const MARK_COLOR = "#f43f5e";

const round = (box: InspectBox) =>
  [box.x, box.y, box.width, box.height].map(Math.round);

function describe(annotation: Annotation, index: number): GraphContextItem {
  const { drawing, note, element } = annotation;
  const [x, y, width, height] = round(drawing.box);
  const lines = [
    `Note: ${note.trim() || "(no note)"}`,
    `Mark: ${drawing.kind}`,
    `Marked area: x ${x}, y ${y}, ${width}×${height} CSS px`,
  ];
  if (element) {
    lines.push(`Element: <${element.tag}> ${element.selector}`);
    if (element.text) lines.push(`Text: ${element.text}`);
    const styles = Object.entries(element.styles)
      .map(([name, value]) => `${name}: ${value}`)
      .join("; ");
    if (styles) lines.push(`Styles: ${styles}`);
    if (element.html) lines.push(`HTML: ${element.html}`);
  }
  const summary = note.trim() || (element ? `<${element.tag}>` : drawing.kind);
  return {
    id: `mark:${annotation.id}`,
    label: `#${index + 1} ${summary.length > 40 ? `${summary.slice(0, 40)}…` : summary}`,
    detail: lines.join("\n"),
  };
}

/** The page and its marks, described for the agent. */
function annotationContext(
  shot: BrowserCapture | null,
  annotations: Annotation[],
): GraphContextItem[] {
  if (!shot?.url) return [];
  const viewport = `\nViewport: ${Math.round(shot.width)}×${Math.round(shot.height)} CSS px.`;
  return [
    {
      id: "page",
      label: shot.title || shot.url,
      detail: `URL: ${shot.url}${viewport}`,
    },
    ...annotations.map(describe),
  ];
}

function loadImage(source: string) {
  const image = new Image();
  image.src = source;
  return image.decode().then(() => image);
}

/** Draws the numbered marks onto the screenshot. */
async function annotatedImage(
  shot: BrowserCapture,
  drawings: MarkDrawing[],
): Promise<ChatImage> {
  const image = await loadImage(shot.image);
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not draw the annotated screenshot.");
  context.drawImage(image, 0, 0);
  context.scale(
    image.naturalWidth / shot.width,
    image.naturalHeight / shot.height,
  );
  context.lineWidth = 3;
  context.lineCap = "round";
  context.lineJoin = "round";
  context.strokeStyle = MARK_COLOR;
  context.font = "600 13px system-ui, sans-serif";
  context.textBaseline = "middle";
  drawings.forEach((drawing, index) => {
    context.stroke(new Path2D(drawingPath(drawing)));
    const label = String(index + 1);
    const size = 20;
    const badge = Math.max(size, context.measureText(label).width + 10);
    const x = Math.max(0, Math.min(drawing.box.x, shot.width - badge));
    const y = Math.max(0, drawing.box.y - size);
    context.fillStyle = MARK_COLOR;
    context.fillRect(x, y, badge, size);
    context.fillStyle = "#fff";
    context.fillText(label, x + 5, y + size / 2);
  });
  for (const [mimeType, quality] of [
    ["image/png", undefined],
    ["image/jpeg", 0.85],
    ["image/jpeg", 0.6],
  ] as const) {
    const data = canvas.toDataURL(mimeType, quality).split(",")[1] ?? "";
    if (data && data.length <= MAX_IMAGE_DATA) return { data, mimeType };
  }
  throw new Error("The annotated screenshot is too large to send.");
}

/** Freezes the page as a screenshot and keeps numbered marks drawn on it. */
export function usePageAnnotations(scope: string | null) {
  const [shot, setShot] = useState<BrowserCapture | null>(null);
  const [history, setHistory] = useState(() =>
    newAnnotationHistory<Annotation[]>([]),
  );
  const [elements, setElements] = useState<
    Record<number, InspectedElement | null>
  >({});
  const annotations = history.present.map((item) => ({
    ...item,
    element: elements[item.id],
  }));
  const [capturing, setCapturing] = useState(false);
  const [error, setError] = useState("");
  const [prepared, setPrepared] = useState<{
    shot: BrowserCapture;
    drawingKey: string;
    image: ChatImage | null;
  }>();
  const capture = useRef(0);

  function stop() {
    capture.current++;
    setCapturing(false);
    setShot(null);
    setHistory(newAnnotationHistory([]));
    setElements({});
    setPrepared(undefined);
    setError("");
  }
  const clearScope = useEffectEvent(stop);

  // biome-ignore lint/correctness/useExhaustiveDependencies: Changing workspace or session invalidates outstanding captures.
  useLayoutEffect(() => {
    // aislop-ignore-next-line react/set-state-in-effect -- a change of annotation scope clears the old capture
    clearScope();
    return () => {
      // aislop-ignore-next-line react-hooks/exhaustive-deps -- the counter is a mutable token, not a captured value
      capture.current++;
    };
  }, [scope]);

  async function start() {
    const request = ++capture.current;
    setError("");
    setCapturing(true);
    try {
      const screenshot = await captureBrowser(false);
      if (request === capture.current) setShot(screenshot);
    } catch (cause) {
      if (request === capture.current)
        setError(
          typeof cause === "string" ? cause : "Could not capture this page.",
        );
    } finally {
      if (request === capture.current) setCapturing(false);
    }
  }

  function add(drawing: MarkDrawing) {
    const id = Date.now() + Math.random();
    setHistory((current) =>
      recordAnnotationChange(current, [
        ...current.present,
        { id, drawing, note: "", element: undefined },
      ]),
    );
    const region = drawing.target
      ? { ...drawing.target, width: 0, height: 0 }
      : drawing.box;
    const request = capture.current;
    function store(element: InspectedElement | null) {
      if (request === capture.current)
        setElements((current) => ({ ...current, [id]: element }));
    }
    if (!shot) return id;
    void inspectBrowser([region], shot.target).then(
      ([element]) => store(element ?? null),
      () => store(null),
    );
    return id;
  }

  const updateNote = (id: number, note: string) =>
    setHistory((current) =>
      recordAnnotationChange(
        current,
        current.present.map((item) =>
          item.id === id ? { ...item, note } : item,
        ),
        id,
      ),
    );

  const remove = (id: number) =>
    setHistory((current) =>
      recordAnnotationChange(
        current,
        current.present.filter((item) => item.id !== id),
      ),
    );

  // Notes change on every keystroke; only the drawings change the image.
  const drawingKey = JSON.stringify(annotations.map(({ drawing }) => drawing));
  useEffect(() => {
    const list: MarkDrawing[] = JSON.parse(drawingKey);
    if (!shot || !list.length) return;
    let cancelled = false;
    annotatedImage(shot, list).then(
      (image) => {
        if (!cancelled) setPrepared({ shot, drawingKey, image });
      },
      () => {
        if (!cancelled) setPrepared({ shot, drawingKey, image: null });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [shot, drawingKey]);

  const currentImage =
    prepared?.shot === shot && prepared.drawingKey === drawingKey
      ? prepared
      : undefined;
  return {
    shot,
    annotations,
    images: currentImage?.image ? [currentImage.image] : [],
    imagePending: Boolean(shot && annotations.length && !currentImage),
    imageFailed: currentImage?.image === null,
    capturing,
    error,
    dismissError: () => setError(""),
    start: () => void start(),
    stop,
    add,
    updateNote,
    finishNote: () =>
      setHistory((current) => ({ ...current, editId: undefined })),
    remove,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
    undo: () => setHistory((current) => moveAnnotationHistory(current, "undo")),
    redo: () => setHistory((current) => moveAnnotationHistory(current, "redo")),
  };
}

export type PageAnnotations = ReturnType<typeof usePageAnnotations>;

export function browserAnnotationAttachment(marks: PageAnnotations) {
  const count = marks.annotations.length;
  if (!marks.shot || count === 0) return undefined;
  return {
    text: (draft: string) =>
      formatDiscussContext(draft, {
        source: "the browser",
        items: annotationContext(marks.shot, marks.annotations),
      }),
    images: marks.images,
    imagePending: marks.imagePending,
    blocked: false,
    summary: `${count} browser ${count === 1 ? "mark" : "marks"} will be sent with this message.`,
    onSent: marks.stop,
  };
}
