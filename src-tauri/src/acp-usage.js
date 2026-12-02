// Token usage from an ACP agent's prompt result, mapped onto Pi's usage record.
export const tokenCount = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : 0);

// The prompt result sums every model call in the agent's turn. Its breakdown goes on the reply that
// ends the turn, so Pi's totals match the agent's; totalTokens keeps the last reply's occupancy,
// which Pi reads as the context size. Pi also reads a finished reply's input + cacheRead as its
// context for the overflow check, so a turn whose reads pass the window keeps the occupancy.
export function applyTurnUsage(usage, reported, contextWindow) {
  const input = tokenCount(reported?.inputTokens);
  const cacheRead = tokenCount(reported?.cachedReadTokens);
  if (!reported || (contextWindow && input + cacheRead >= contextWindow)) {
    usage.input = usage.totalTokens;
    return;
  }
  Object.assign(usage, { input, output: tokenCount(reported.outputTokens), cacheRead, cacheWrite: tokenCount(reported.cachedWriteTokens) });
}
