import { invoke } from "@tauri-apps/api/core";
import { toast } from "sonner";
import { desktopPreferences } from "../settings/desktop-preferences";
import { type ChatImage, MAX_IMAGE_DATA, MAX_IMAGES } from "./chat-image";
import type { QueuedPrompt, SessionView } from "./pi-workspace-state";

const pending = new Map<string, Promise<void>>();
const failed = new Set<string>();

function images(value: unknown): value is ChatImage[] {
  return (
    Array.isArray(value) &&
    value.length <= MAX_IMAGES &&
    value.every(
      (image) =>
        (image?.mimeType === "image/png" || image?.mimeType === "image/jpeg") &&
        (image.caption === undefined || typeof image.caption === "string") &&
        typeof image.data === "string" &&
        image.data.length <= MAX_IMAGE_DATA,
    )
  );
}

export async function recoverComposer(id: string, processId: string) {
  await pending.get(id);
  const saved = await invoke<string | null>("read_composer", {
    sessionId: id,
    processId,
  });
  if (!saved) return;
  const data: unknown = JSON.parse(saved);
  if (
    !data ||
    typeof data !== "object" ||
    !("draft" in data) ||
    typeof data.draft !== "string" ||
    !("draftImages" in data) ||
    !images(data.draftImages) ||
    !("queue" in data) ||
    !Array.isArray(data.queue)
  )
    throw new Error("Cannot read saved draft.");
  const recoveredQueue: QueuedPrompt[] = data.queue.map((q: unknown) => {
    if (
      !q ||
      typeof q !== "object" ||
      !("text" in q) ||
      typeof q.text !== "string" ||
      !("images" in q) ||
      !images(q.images)
    )
      throw new Error("Cannot read saved follow-up.");
    return { id: crypto.randomUUID(), text: q.text, images: q.images };
  });
  return { draft: data.draft, draftImages: data.draftImages, recoveredQueue };
}

export async function flushAllComposers() {
  await Promise.all(pending.values());
  return failed.size === 0 && pending.size === 0;
}

export async function flushComposer(id: string) {
  await pending.get(id);
  if (failed.has(id))
    throw new Error(
      "Could not save your draft. Keep this session open and retry.",
    );
}

// Only write when the composer changes, never on each streaming token.
export function saveComposer(before: SessionView, after: SessionView) {
  const session = after.session;
  if (
    !session ||
    session.setup ||
    session.temporary ||
    before.session?.processId !== session.processId ||
    (before.draft === after.draft &&
      before.draftImages === after.draftImages &&
      before.queue === after.queue &&
      before.recoveredQueue === after.recoveredQueue)
  )
    return;
  const { id, processId } = session;
  const { draft, draftImages, queue, recoveredQueue } = after;
  const save = (pending.get(id) ?? Promise.resolve())
    .then(async () => {
      if (pending.get(id) !== save) return;
      const contents =
        draft || draftImages.length || queue.length || recoveredQueue.length
          ? JSON.stringify({
              draft,
              draftImages,
              queue: [...recoveredQueue, ...queue],
            })
          : null;
      await invoke("save_composer", { sessionId: id, processId, contents });
      failed.delete(id);
    })
    .catch((error: unknown) => {
      failed.add(id);
      toast.error("Could not save this draft", {
        id: "draft-save",
        description: String(error),
      });
    })
    .finally(() => {
      if (pending.get(id) === save) pending.delete(id);
    });
  pending.set(id, save);
}

const key = "armetiq:last-sessions";
export function rememberedSessions() {
  const sessions = new Map<string, [string, string]>();
  try {
    const saved: unknown = JSON.parse(desktopPreferences.read(key) ?? "{}");
    if (saved && typeof saved === "object")
      for (const [root, id] of Object.entries(saved))
        if (typeof id === "string") sessions.set(root, [id, ""]);
  } catch {
    return sessions;
  }
  return sessions;
}

export function rememberSessions(sessions: Map<string, [string, string]>) {
  desktopPreferences.write(
    key,
    JSON.stringify(
      Object.fromEntries(Array.from(sessions, ([root, [id]]) => [root, id])),
    ),
  );
}
