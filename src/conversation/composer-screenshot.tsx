import { ArrowLeft, ArrowRight, X } from "lucide-react";
import { Tooltip } from "radix-ui";
import { type ClipboardEvent, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { HoverCard } from "../components/ui/hover-card";
import { InlineError } from "../components/ui/inline-error";
import {
  type ChatImage,
  imageSource,
  MAX_IMAGE_DATA,
  MAX_IMAGES,
} from "../engine/chat-image";

// FileReader encodes every three bytes as four base64 characters.
const maxImageBytes = Math.floor(MAX_IMAGE_DATA / 4) * 3;
const maxClipboardBytes = 24 * 1024 * 1024;

async function readScreenshot(
  file: File,
  mimeType: ChatImage["mimeType"],
): Promise<ChatImage> {
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("No image data"));
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  const preview = new Image();
  preview.src = url;
  await preview.decode();
  if (file.size <= maxImageBytes)
    return { mimeType, data: url.slice(url.indexOf(",") + 1) };

  const scale = Math.min(
    1,
    2000 / Math.max(preview.naturalWidth, preview.naturalHeight),
  );
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(preview.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(preview.naturalHeight * scale));
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) throw new Error("Canvas unavailable");
  context.drawImage(preview, 0, 0, canvas.width, canvas.height);
  const data = canvas.toDataURL("image/jpeg", 0.85).split(",")[1];
  if (!data || data.length > MAX_IMAGE_DATA) throw new Error("Image too large");
  return { mimeType: "image/jpeg", data };
}

function pasteError(files: File[], room: number): string | null {
  if (room <= 0) return `You can attach up to ${MAX_IMAGES} screenshots.`;
  if (files.length > room)
    return `You can attach ${room} more screenshot${room === 1 ? "" : "s"}.`;
  if (files.some(({ type }) => type !== "image/png" && type !== "image/jpeg"))
    return "Choose PNG or JPEG images.";
  if (files.some(({ size }) => size > maxClipboardBytes))
    return "Screenshot is too large. Copy a smaller area and try again.";
  return null;
}

/** The caller is keyed by process ID, so changing sessions cancels pending paste results. */
export function useScreenshotPaste(
  count: number,
  addImages: (images: ChatImage[]) => void,
) {
  const pending = useRef<symbol | null>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useLayoutEffect(() => {
    return () => {
      pending.current = null;
    };
  }, []);

  function paste(event: ClipboardEvent<HTMLElement>) {
    const { ariaDisabled, ariaReadOnly } = event.currentTarget;
    if (ariaDisabled === "true" || ariaReadOnly === "true") return;
    const files = [...event.clipboardData.files].filter(({ type }) =>
      type.startsWith("image/"),
    );
    if (!files.length) return;
    if (!event.clipboardData.getData("text/plain")) event.preventDefault();
    attachFiles(files);
  }

  function attachFiles(files: File[]) {
    if (!files.length || pending.current) return;
    const problem = pasteError(files, MAX_IMAGES - count);
    if (problem) {
      setError(problem);
      return;
    }
    const request = Symbol();
    pending.current = request;
    setError(null);
    setReading(true);
    void Promise.all(
      files.map((file) =>
        readScreenshot(file, file.type as ChatImage["mimeType"]),
      ),
    )
      .then((images) => {
        if (pending.current === request) addImages(images);
      })
      .catch(() => {
        if (pending.current === request)
          setError("Could not read the image. Try choosing it again.");
      })
      .finally(() => {
        if (pending.current !== request) return;
        pending.current = null;
        setReading(false);
      });
  }

  return {
    paste,
    attachFiles,
    reading,
    error,
    clearError: () => setError(null),
  };
}

function Thumbnail({
  image,
  label,
  onRemove,
}: {
  image: ChatImage;
  label: string;
  onRemove: () => void;
}) {
  const source = imageSource(image);
  return (
    <div className="relative">
      <Tooltip.Root>
        <Tooltip.Trigger asChild>
          <button
            type="button"
            aria-label={`Preview ${label.toLowerCase()}`}
            className="block rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <img
              src={source}
              alt={label}
              className="size-14 rounded-md border border-border bg-muted object-cover"
            />
          </button>
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content
            side="top"
            sideOffset={8}
            collisionPadding={12}
            className="z-50 rounded-lg border border-border bg-popover p-1 shadow-lg data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=delayed-open]:animate-in data-[state=delayed-open]:fade-in-0"
          >
            <img
              src={source}
              alt=""
              className="max-h-[min(24rem,60vh)] max-w-[min(32rem,80vw)] rounded-md object-contain"
            />
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
      <HoverCard
        content={`Remove ${label.toLowerCase()}`}
        side="top"
        align="end"
      >
        <button
          type="button"
          aria-label={`Remove ${label.toLowerCase()}`}
          onClick={onRemove}
          className="absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full border border-border bg-background text-muted-foreground shadow-sm transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <X aria-hidden="true" className="size-3" />
        </button>
      </HoverCard>
    </div>
  );
}

export function ComposerScreenshots({
  images,
  reading,
  error,
  hint,
  onRemove,
  onDismissError,
  onMove,
  onCaption,
}: {
  images: ChatImage[];
  reading: boolean;
  error: string | null;
  hint: string | null;
  onRemove: (index: number) => void;
  onDismissError: () => void;
  onMove: (index: number, direction: -1 | 1) => void;
  onCaption: (image: ChatImage, caption: string) => void;
}) {
  if (!images.length && !reading && !error) return null;
  return (
    <div className="space-y-2 px-3 pt-3 text-xs text-muted-foreground">
      {images.length > 0 && (
        <Tooltip.Provider delayDuration={250} skipDelayDuration={100}>
          <ul
            aria-label="Attached screenshots"
            className="flex flex-wrap gap-2.5 pt-1.5 pr-1.5"
          >
            {images.map((image, index) => (
              <li
                // biome-ignore lint/suspicious/noArrayIndexKey: attachment slots have no independent identity; captions are controlled by image
                key={index}
                className="flex min-w-0 flex-wrap items-center gap-2"
              >
                <Thumbnail
                  image={image}
                  label={`Screenshot ${index + 1}`}
                  onRemove={() => onRemove(index)}
                />
                <div className="flex min-w-0 flex-col gap-1">
                  <Input
                    className="w-28 text-xs"
                    aria-label={`Caption for screenshot ${index + 1}`}
                    placeholder="Add caption"
                    value={image.caption ?? ""}
                    onChange={(event) => onCaption(image, event.target.value)}
                  />
                  {images.length > 1 && (
                    <div className="flex">
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        aria-label={`Move screenshot ${index + 1} earlier`}
                        disabled={index === 0}
                        onClick={() => onMove(index, -1)}
                      >
                        <ArrowLeft aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        aria-label={`Move screenshot ${index + 1} later`}
                        disabled={index === images.length - 1}
                        onClick={() => onMove(index, 1)}
                      >
                        <ArrowRight aria-hidden="true" />
                      </Button>
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </Tooltip.Provider>
      )}
      {(reading || (images.length > 0 && hint)) && (
        <p role="status">{reading ? "Reading screenshot…" : hint}</p>
      )}
      {error && (
        <InlineError
          compact
          message={error}
          action={{ label: "Dismiss", onClick: onDismissError }}
        />
      )}
    </div>
  );
}
