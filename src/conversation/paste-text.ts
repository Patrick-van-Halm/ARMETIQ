/** Number of ``` fence lines before `offset`; odd means the caret is inside an open fence. */
function insideOpenFence(draft: string, offset: number) {
  const fences = draft.slice(0, offset).match(/^[ \t]*```/gm);
  return (fences?.length ?? 0) % 2 === 1;
}

/**
 * Normalizes pasted plain text. Leading and trailing blank lines and whitespace are trimmed,
 * except in code: inside an open ``` fence, or when the paste itself is a fenced block.
 * Internal indentation is never changed.
 */
export function pastedText(text: string, draft: string, offset: number) {
  const normalized = text.replace(/\r\n?/g, "\n");
  if (insideOpenFence(draft, offset) || /^\s*```/.test(normalized))
    return normalized;
  // Strip blank leading lines, then leading indentation of the first line only.
  return normalized.replace(/^(?:[ \t]*\n)+/, "").trim();
}
