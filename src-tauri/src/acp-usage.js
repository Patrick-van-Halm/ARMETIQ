// Token usage from an ACP agent's prompt result, mapped onto Pi's usage record.
const isTokenCount = (value) => Number.isSafeInteger(value) && value >= 0;
export const tokenCount = (value) => (isTokenCount(value) ? value : 0);

// The prompt result sums every model call in the turn. Keep a complete breakdown separately;
// Pi reads totalTokens as context occupancy and input + cacheRead for the overflow check.
export function applyTurnUsage(usage, reported, contextWindow) {
  const { inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens } = reported ?? {};
  const counts = [inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens];
  usage.armetiqTurnUsage = counts.every(isTokenCount)
    ? { input: inputTokens, output: outputTokens, cacheRead: cachedReadTokens, cacheWrite: cachedWriteTokens }
    : null;

  // Keep Pi's existing overflow fallback for a turn whose reads exceed the window.
  const input = tokenCount(inputTokens);
  const cacheRead = tokenCount(cachedReadTokens);
  if (!reported || (contextWindow && input + cacheRead >= contextWindow)) {
    usage.input = usage.totalTokens;
    return;
  }
  Object.assign(usage, { input, output: tokenCount(outputTokens), cacheRead, cacheWrite: tokenCount(cachedWriteTokens) });
}
