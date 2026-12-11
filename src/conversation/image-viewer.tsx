import {
  ChevronLeft,
  ChevronRight,
  ImageOff,
  LoaderCircle,
} from "lucide-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button } from "../components/ui/button";
import { Modal } from "../components/ui/modal";
import type { TimelineItem } from "../engine/pi-events";
import { formatSentAt } from "./reply-stats";
import {
  collectImages,
  type GalleryImage,
  gallerySource,
  loadLocalImage,
  localImagePath,
} from "./transcript-images";

type Viewer = {
  root: string | undefined;
  open: (key: string) => void;
};

const ViewerContext = createContext<Viewer | null>(null);

function useSource(image: GalleryImage) {
  const direct = gallerySource(image);
  const [loaded, setLoaded] = useState<{ path: string; src: string | null }>();
  useEffect(() => {
    const path = image.path;
    if (direct || !path) return;
    let live = true;
    loadLocalImage(path).then(
      (src) => live && setLoaded({ path, src }),
      () => live && setLoaded({ path, src: null }),
    );
    return () => {
      live = false;
    };
  }, [direct, image.path]);
  if (direct) return { src: direct, failed: false };
  const current = loaded?.path === image.path ? loaded : undefined;
  return { src: current?.src ?? null, failed: current?.src === null };
}

function Picture({
  image,
  className,
}: {
  image: GalleryImage;
  className: string;
}) {
  const { src, failed } = useSource(image);
  if (src) return <img src={src} alt={image.alt} className={className} />;
  return (
    <span
      role="status"
      className={`flex items-center justify-center gap-1.5 text-xs text-muted-foreground ${className}`}
    >
      {failed ? (
        <ImageOff aria-hidden="true" className="size-3.5 shrink-0" />
      ) : (
        <LoaderCircle
          aria-hidden="true"
          className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
        />
      )}
      {failed ? (
        "Couldn’t load this image"
      ) : (
        <span className="sr-only">Loading {image.alt}</span>
      )}
    </span>
  );
}

function ImageViewerModal({
  groups,
  selected,
  onSelect,
  onClose,
}: {
  groups: ReturnType<typeof collectImages>;
  selected: string;
  onSelect: (key: string) => void;
  onClose: () => void;
}) {
  const all = groups.flatMap(({ images }) => images);
  const index = Math.max(
    0,
    all.findIndex(({ key }) => key === selected),
  );
  const image = all[index];
  const list = useRef<HTMLElement>(null);
  useEffect(() => {
    list.current
      ?.querySelector(`[data-key="${CSS.escape(selected)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  const step = (by: number) => {
    const next = all[index + by];
    if (next) onSelect(next.key);
  };
  return (
    <Modal
      title="Images"
      open
      onClose={onClose}
      className="h-[min(48rem,calc(100dvh-2rem))] w-[min(72rem,calc(100%-2rem))]"
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft") step(-1);
        else if (event.key === "ArrowRight") step(1);
        else return;
        event.preventDefault();
      }}
    >
      <div className="flex min-h-0 flex-1">
        <figure className="flex min-w-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1 items-center justify-center bg-muted/30 p-3">
            {image && (
              <Picture
                key={image.key}
                image={image}
                className="max-h-full max-w-full rounded-md object-contain"
              />
            )}
          </div>
          <figcaption className="flex h-9 shrink-0 items-center gap-2 border-t border-border px-3 text-xs text-muted-foreground">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Previous image"
              aria-keyshortcuts="ArrowLeft"
              disabled={index === 0}
              onClick={() => step(-1)}
            >
              <ChevronLeft aria-hidden="true" />
            </Button>
            <span className="tabular-nums">
              {index + 1} of {all.length}
            </span>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Next image"
              aria-keyshortcuts="ArrowRight"
              disabled={index === all.length - 1}
              onClick={() => step(1)}
            >
              <ChevronRight aria-hidden="true" />
            </Button>
            <span className="min-w-0 truncate">{image?.alt}</span>
          </figcaption>
        </figure>
        <nav
          ref={list}
          aria-label="Images in this conversation"
          className="w-36 shrink-0 space-y-3 overflow-y-auto border-l border-border p-2 sm:w-56"
        >
          {groups.map((group) => (
            <section key={group.id} aria-label={`${group.author} message`}>
              <h3 className="mb-1.5 px-1 text-xs text-muted-foreground tabular-nums">
                <span className="font-medium text-foreground">
                  {group.author}
                </span>
                {group.sentAt !== undefined &&
                  ` · ${formatSentAt(group.sentAt)}`}
              </h3>
              <ul className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {group.images.map((item) => (
                  <li key={item.key}>
                    <button
                      type="button"
                      aria-label={item.alt}
                      aria-current={item.key === image?.key}
                      data-key={item.key}
                      onClick={() => onSelect(item.key)}
                      className={`block w-full overflow-hidden rounded-md border outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset ${item.key === image?.key ? "border-primary ring-2 ring-primary" : "border-border hover:border-primary/50"}`}
                    >
                      <Picture
                        image={item}
                        className="aspect-video w-full bg-muted object-cover"
                      />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </nav>
      </div>
    </Modal>
  );
}

/** Gives transcript images a shared viewer with every image in the conversation. */
export function ImageViewerProvider({
  items,
  root,
  children,
}: {
  items: TimelineItem[];
  root: string | undefined;
  children: ReactNode;
}) {
  const groups = useMemo(() => collectImages(items, root), [items, root]);
  const [selected, setSelected] = useState<string | null>(null);
  // The viewer falls back to the first image when the key isn't in the conversation.
  const viewer = useMemo<Viewer>(() => ({ root, open: setSelected }), [root]);
  return (
    <ViewerContext.Provider value={viewer}>
      {children}
      {selected && (
        <ImageViewerModal
          groups={groups}
          selected={selected}
          onSelect={setSelected}
          onClose={() => setSelected(null)}
        />
      )}
    </ViewerContext.Provider>
  );
}

/** A button that opens the viewer, or the plain content outside a transcript. */
export function ViewImageButton({
  viewKey,
  label,
  className,
  children,
}: {
  viewKey: string | undefined;
  label: string;
  className?: string;
  children: ReactNode;
}) {
  const viewer = useContext(ViewerContext);
  if (!viewer || viewKey === undefined) return children;
  return (
    <button
      type="button"
      aria-label={`Open ${label} in the image viewer`}
      onClick={() => viewer.open(viewKey)}
      className={`block cursor-zoom-in rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50 ${className ?? ""}`}
    >
      {children}
    </button>
  );
}

/** A local PNG or JPEG the agent showed in its reply. */
export function LocalImage({ src, alt }: { src: string; alt: string }) {
  const root = useContext(ViewerContext)?.root;
  const path = localImagePath(src, root);
  const label = alt || "Image";
  if (!path)
    return (
      <span className="text-muted-foreground">{label} (image unavailable)</span>
    );
  return (
    <ViewImageButton
      viewKey={path}
      label={label}
      className="my-2 inline-block max-w-full align-top"
    >
      <Picture
        image={{ key: path, alt: label, path }}
        className="max-h-80 min-h-24 max-w-full min-w-40 rounded-md border border-border bg-muted object-contain"
      />
    </ViewImageButton>
  );
}
