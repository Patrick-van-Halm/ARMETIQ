import { invoke } from "@tauri-apps/api/core";
import { type ChatImage, imageSource } from "../engine/chat-image";
import type { TimelineItem } from "../engine/pi-events";
import { isFileHref } from "../workspace/files/file-links";

export type GalleryImage = {
  /** User images: `<message id>:<index>`. Agent images: the resolved file path. */
  key: string;
  alt: string;
  image?: ChatImage;
  path?: string;
};

export type GalleryGroup = {
  id: string;
  author: "You" | "Agent";
  sentAt: number | undefined;
  images: GalleryImage[];
};

/** True for Markdown image sources that name a local PNG or JPEG file. */
export function isLocalImage(src: string | undefined): src is string {
  return isFileHref(src) && /\.(png|jpe?g)$/i.test(src.replace(/[?#].*$/, ""));
}

/** Resolves an agent-written image path to an absolute local path, or null. */
export function localImagePath(src: string, root?: string): string | null {
  let path = src;
  if (/^file:/i.test(src)) {
    try {
      const url = new URL(src);
      path = `${url.host ? `//${url.host}` : ""}${decodeURIComponent(url.pathname)}`;
      if (/^\/[a-z]:\//i.test(path)) path = path.slice(1);
    } catch {
      return null;
    }
  } else {
    try {
      path = decodeURI(src);
    } catch {
      // Keep the raw path when it is not valid percent-encoding.
    }
  }
  if (/^([a-z]:)?[\\/]/i.test(path)) return path;
  if (!root || path.split(/[\\/]/).includes("..")) return null;
  return `${root.replace(/[\\/]+$/, "")}/${path.replace(/^(\.[\\/])+/, "")}`;
}

// Matches ![alt](<path with spaces>) and ![alt](path).
const markdownImage = /!\[([^\]]*)\]\((?:<([^>\n]+)>|([^)\s]+))/g;

/** Every image shown in the conversation, grouped by the message that holds it. */
export function collectImages(
  items: TimelineItem[],
  root?: string,
): GalleryGroup[] {
  const groups: GalleryGroup[] = [];
  for (const item of items) {
    if (item.kind !== "message") continue;
    const images: GalleryImage[] =
      item.role === "user"
        ? (item.images ?? []).map((image, index) => ({
            key: `${item.id}:${index}`,
            alt: `Screenshot ${index + 1}`,
            image,
          }))
        : [...item.text.matchAll(markdownImage)].flatMap(
            ([, alt = "", bracketed, bare]) => {
              const src = bracketed ?? bare;
              const path = isLocalImage(src) && localImagePath(src, root);
              return path ? [{ key: path, alt: alt || "Image", path }] : [];
            },
          );
    const unique = images.filter(
      ({ key }, index) =>
        images.findIndex((other) => other.key === key) === index,
    );
    if (unique.length)
      groups.push({
        id: item.id,
        author: item.role === "user" ? "You" : "Agent",
        sentAt: item.sentAt,
        images: unique,
      });
  }
  return groups;
}

const loaded = new Map<string, Promise<string>>();

/** Reads a local PNG or JPEG as a data URL; the app's content policy blocks file URLs. */
export function loadLocalImage(path: string): Promise<string> {
  let request = loaded.get(path);
  if (!request) {
    request = invoke<string>("read_chat_image", { path });
    // Forget failures so a file written later can still load.
    void request.catch(() => loaded.delete(path));
    loaded.set(path, request);
    if (loaded.size > 64) loaded.delete(loaded.keys().next().value ?? "");
  }
  return request;
}

export function gallerySource(image: GalleryImage): string | null {
  return image.image ? imageSource(image.image) : null;
}
