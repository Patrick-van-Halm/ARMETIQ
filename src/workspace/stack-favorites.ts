import { desktopPreferences } from "../settings/desktop-preferences";

const key = "armetiq:stack-history";

type StackHistory = {
  favorites: string[];
  // Zero marks a stack removed from recents; it remains searchable.
  openedAt: Record<string, number>;
};

export function stackHistory(): StackHistory {
  try {
    const value: unknown = JSON.parse(desktopPreferences.read(key) ?? "null");
    if (value && typeof value === "object") {
      const favorites = "favorites" in value ? value.favorites : null;
      const openedAt = "openedAt" in value ? value.openedAt : null;
      return {
        favorites: Array.isArray(favorites)
          ? favorites.filter((id): id is string => typeof id === "string")
          : [],
        openedAt:
          openedAt && typeof openedAt === "object" && !Array.isArray(openedAt)
            ? Object.fromEntries(
                Object.entries(openedAt).filter(
                  ([, time]) =>
                    typeof time === "number" && Number.isFinite(time),
                ),
              )
            : {},
      };
    }
  } catch {
    // Treat an unreadable preference as empty history.
  }
  return { favorites: [], openedAt: {} };
}

function save(history: StackHistory) {
  desktopPreferences.write(key, JSON.stringify(history));
  return history;
}

export function rememberStack(id: string) {
  const history = stackHistory();
  return save({
    ...history,
    openedAt: { ...history.openedAt, [id]: Date.now() },
  });
}

export function toggleStackFavorite(id: string) {
  const history = stackHistory();
  const { favorites } = history;
  return save({
    ...history,
    favorites: favorites.includes(id)
      ? favorites.filter((item) => item !== id)
      : [...favorites, id],
  });
}

export function clearRecentStacks() {
  const history = stackHistory();
  return save({
    ...history,
    openedAt: Object.fromEntries(
      Object.keys(history.openedAt).map((id) => [id, 0]),
    ),
  });
}

export function forgetRecentStack(id: string) {
  const history = stackHistory();
  return save({ ...history, openedAt: { ...history.openedAt, [id]: 0 } });
}
