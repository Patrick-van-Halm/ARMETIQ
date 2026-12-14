import type { Block } from "./transcript-blocks";

// Pi rebuilds message IDs on every replay. Keep the durable identity separate
// from live tool IDs, which are still needed to expand and navigate activity.
export function readingKeys(blocks: readonly Block[]) {
  const occurrences = new Map<string, number>();
  let turn = "start";
  return blocks.map((block, index) => {
    if (block.kind === "user") turn = String(block.message.sentAt ?? index);
    const key = `${block.kind}:${turn}`;
    const occurrence = occurrences.get(key) ?? 0;
    occurrences.set(key, occurrence + 1);
    return `${key}:${occurrence}`;
  });
}
