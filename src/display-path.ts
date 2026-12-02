/**
 * Drops Windows' extended-length prefix (`\\?\C:\…`, `\\?\UNC\server\…`) so
 * paths read normally. Display only: keep raw paths for IDs and native calls.
 */
export function displayPath(text: string): string {
  return text.replace(/\\\\\?\\(UNC\\)?/gi, (_prefix, unc) =>
    unc ? "\\\\" : "",
  );
}
