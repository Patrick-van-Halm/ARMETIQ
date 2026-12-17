// The chat ID survives engine restarts. A process ID only owns a live tab lock.
export function sessionBrowserProfile(
  mainRoot: string | undefined,
  sessionId: string | undefined,
) {
  return mainRoot && sessionId
    ? `session:${sessionId}:${mainRoot}`
    : (mainRoot ?? "");
}

// Bookmarks and mandatory site prompts remain workspace preferences.
export function browserWorkspace(profile: string) {
  return profile.replace(/^session:[^:]+:/, "");
}
