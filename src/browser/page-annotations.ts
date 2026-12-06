import { useCallback, useEffect, useState } from "react";
import { type ChatImage, MAX_IMAGE_DATA } from "../engine/chat-image";
import type { GraphContextItem } from "../workspace/code-graph/graph-context";
import {
  type BrowserCapture,
  captureBrowser,
  type InspectBox,
  type InspectedElement,
  inspectBrowser,
} from "./browser-client";

export type Annotation = {
  id: number;
  box: InspectBox;
  note: string;
  /** `undefined` while the element under the mark is being looked up. */
  element: InspectedElement | null | undefined;
};

/** Marks drawn on the screenshot and on the copy sent to the agent. */
export const MARK_COLOR = "#f43f5e";

const round = (box: InspectBox) =>
  [box.x, box.y, box.width, box.height].map(Math.round);

function describe(annotation: Annotation, index: number): GraphContextItem {
  const { box, note, element } = annotation;
  const [x, y, width, height] = round(box);
  const lines = [
    `Note: ${note.trim() || "(no note)"}`,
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
  const summary = note.trim() || (element ? `<${element.tag}>` : "area");
  return {
    id: `mark:${annotation.id}`,
    label: `#${index + 1} ${summary.length > 40 ? `${summary.slice(0, 40)}…` : summary}`,
    detail: lines.join("\n"),
  };
}

/** The page and its marks, described for the agent. */
export function annotationContext(
  page: { url: string; title: string } | null,
  shot: BrowserCapture | null,
  annotations: Annotation[],
): GraphContextItem[] {
  const shown = shot ?? page;
  if (!shown?.url) return [];
  const viewport = shot
    ? `\nViewport: ${Math.round(shot.width)}×${Math.round(shot.height)} CSS px. The attached screenshot shows numbered boxes matching the marks below.`
    : "";
  return [
    {
      id: "page",
      label: shown.title || shown.url,
      detail: `URL: ${shown.url}${viewport}`,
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
  boxes: InspectBox[],
): Promise<ChatImage> {
  const image = await loadImage(shot.image);
  const scale = image.naturalWidth / shot.width;
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not draw the annotated screenshot.");
  context.drawImage(image, 0, 0);
  context.lineWidth = 3 * scale;
  context.font = `600 ${13 * scale}px system-ui, sans-serif`;
  context.textBaseline = "middle";
  boxes.forEach((box, index) => {
    const [x, y, width, height] = [box.x, box.y, box.width, box.height].map(
      (value) => value * scale,
    ) as [number, number, number, number];
    context.strokeStyle = MARK_COLOR;
    context.strokeRect(x, y, width, height);
    const label = String(index + 1);
    const size = 20 * scale;
    const badge = Math.max(size, context.measureText(label).width + 10 * scale);
    context.fillStyle = MARK_COLOR;
    context.fillRect(x, Math.max(0, y - size), badge, size);
    context.fillStyle = "#fff";
    context.fillText(label, x + 5 * scale, Math.max(0, y - size) + size / 2);
  });
  for (const [mimeType, quality] of [
    ["image/png", undefined],
    ["image/jpeg", 0.85],
    ["image/jpeg", 0.6],
  ] as const) {
    const data = canvas.toDataURL(mimeType, quality).split(",")[1] ?? "";
    if (data.length <= MAX_IMAGE_DATA) return { data, mimeType };
  }
  throw new Error("The annotated screenshot is too large to send.");
}

/** Freezes the page as a screenshot and keeps numbered marks drawn on it. */
export function usePageAnnotations(research: boolean) {
  const [shot, setShot] = useState<BrowserCapture | null>(null);
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [capturing, setCapturing] = useState(false);
  const [error, setError] = useState("");
  const [images, setImages] = useState<ChatImage[]>([]);

  const stop = useCallback(() => {
    setShot(null);
    setAnnotations([]);
    setImages([]);
  }, []);

  async function start() {
    setError("");
    setCapturing(true);
    try {
      setShot(await captureBrowser(research));
    } catch (cause) {
      setError(
        typeof cause === "string" ? cause : "Could not capture this page.",
      );
    } finally {
      setCapturing(false);
    }
  }

  function add(box: InspectBox) {
    const id = Date.now() + Math.random();
    setAnnotations((current) => [
      ...current,
      { id, box, note: "", element: undefined },
    ]);
    inspectBrowser([box], research).then(
      ([element]) => update(id, { element: element ?? null }),
      () => update(id, { element: null }),
    );
    return id;
  }

  function update(id: number, change: Partial<Annotation>) {
    setAnnotations((current) =>
      current.map((item) => (item.id === id ? { ...item, ...change } : item)),
    );
  }

  const remove = (id: number) =>
    setAnnotations((current) => current.filter((item) => item.id !== id));

  // Notes change on every keystroke; only the boxes change the image.
  const boxes = JSON.stringify(annotations.map(({ box }) => box));
  useEffect(() => {
    const list: InspectBox[] = JSON.parse(boxes);
    if (!shot || !list.length) return;
    let cancelled = false;
    annotatedImage(shot, list).then(
      (image) => {
        if (!cancelled) setImages([image]);
      },
      () => {
        if (!cancelled) setImages([]);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [shot, boxes]);

  return {
    shot,
    annotations,
    images: shot && annotations.length ? images : [],
    capturing,
    error,
    dismissError: () => setError(""),
    start: () => void start(),
    stop,
    add,
    update,
    remove,
  };
}

export type PageAnnotations = ReturnType<typeof usePageAnnotations>;
