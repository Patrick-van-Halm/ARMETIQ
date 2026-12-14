export const MAX_IMAGE_DATA = 4 * 1024 * 1024;
export const MAX_IMAGES = 8;
/** Sent as the text of an image-only message, since some providers reject empty text. Hidden in the transcript. */
export const IMAGE_ONLY_PROMPT = "[Image shared as context]";

export type ChatImage = {
  data: string;
  /** Draft-only. Fold into prompt text before dispatch. */
  caption?: string;
  mimeType: "image/png" | "image/jpeg";
};

export function imageSource({ data, mimeType }: ChatImage): string {
  return `data:${mimeType};base64,${data}`;
}
