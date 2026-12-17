/** Compatibility for older Claude transcripts that only recorded a banner. */
export function claudeLimitSummary(text: string): string | null {
  const match = text
    .trim()
    .match(
      /^(?:Claude quota exceeded\.\s*)?you['’]ve (?:hit|reached) your (?:(\d+)[- ]hour|weekly) limit\b(.*)/is,
    );
  if (!match) return null;
  const [, hours, details = ""] = match;
  const limit = hours ? `${hours}h limit` : "Weekly limit";
  return limit + details.replace(/^(\s*·\s*)resets\b/i, "$1Resets");
}
