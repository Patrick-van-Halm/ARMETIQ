import { formatDiscussContext } from "../../conversation/discuss-context";

export type GraphContextItem = { id: string; label: string; detail: string };

/** Sends the selected graph cards with the next chat message. */
export function graphSelectionAttachment(
  items: GraphContextItem[],
  onSent: () => void,
) {
  if (!items.length) return undefined;
  const names = items.map(({ label }) => label).join(", ");
  return {
    text: (draft: string) =>
      formatDiscussContext(draft, {
        source: "Code Graph (projects, APIs, packages, and files)",
        items,
      }),
    images: [],
    imagePending: false,
    blocked: false,
    summary: `${items.length} Code Graph ${items.length === 1 ? "item" : "items"} will be sent with this message: ${names}`,
    onSent,
  };
}
