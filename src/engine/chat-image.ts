export const MAX_IMAGE_DATA = 4 * 1024 * 1024;
export const MAX_IMAGES = 8;

export type ChatImage = {
  data: string;
  mimeType: "image/png" | "image/jpeg";
};

export function imageSource({ data, mimeType }: ChatImage): string {
  return `data:${mimeType};base64,${data}`;
}
