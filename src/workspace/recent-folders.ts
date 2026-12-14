import { desktopPreferences } from "../settings/desktop-preferences";

const recentKey = "armetiq:recent-folders";
const favoriteKey = "armetiq:favorite-folders";
const accessKey = "armetiq:folder-access-times";
const maxFolders = 50;

function read(key: string): string[] {
  try {
    const value: unknown = JSON.parse(desktopPreferences.read(key) ?? "[]");
    if (!Array.isArray(value)) return [];
    const paths = value.filter(
      (item): item is string => typeof item === "string" && item.length > 0,
    );
    return [...new Set(paths)];
  } catch {
    return [];
  }
}

function save(key: string, folders: string[]) {
  desktopPreferences.write(key, JSON.stringify(folders));
  return folders;
}

export function recentFolders() {
  return read(recentKey).slice(0, maxFolders);
}

export function favoriteFolders() {
  return read(favoriteKey);
}

export function folderAccessTimes(): Record<string, number> {
  try {
    const value: unknown = JSON.parse(
      desktopPreferences.read(accessKey) ?? "{}",
    );
    if (typeof value !== "object" || !value || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value).filter(
        (entry): entry is [string, number] =>
          typeof entry[1] === "number" && Number.isFinite(entry[1]),
      ),
    );
  } catch {
    return {};
  }
}

function saveAccessTimes(times: Record<string, number>) {
  const kept = new Set([...recentFolders(), ...favoriteFolders()]);
  const entries = Object.entries(times).filter(([path]) => kept.has(path));
  desktopPreferences.write(
    accessKey,
    JSON.stringify(Object.fromEntries(entries)),
  );
}

export function rememberFolder(path: string) {
  const folders = save(
    recentKey,
    [path, ...recentFolders().filter((item) => item !== path)].slice(
      0,
      maxFolders,
    ),
  );
  saveAccessTimes({ ...folderAccessTimes(), [path]: Date.now() });
  return folders;
}

export function toggleFavorite(path: string) {
  const favorites = favoriteFolders();
  return save(
    favoriteKey,
    favorites.includes(path)
      ? favorites.filter((item) => item !== path)
      : [...favorites, path],
  );
}

export function removeRecentFolder(path: string) {
  save(
    recentKey,
    recentFolders().filter((item) => item !== path),
  );
  saveAccessTimes(folderAccessTimes());
}

export function clearRecentFolders() {
  save(recentKey, []);
  saveAccessTimes(folderAccessTimes());
}

export function relocateFolder(previous: string, replacement: string) {
  if (previous === replacement) return;
  const favorites = favoriteFolders();
  if (favorites.includes(previous)) {
    save(favoriteKey, [
      ...new Set(
        favorites.map((path) => (path === previous ? replacement : path)),
      ),
    ]);
  }
  removeRecentFolder(previous);
  rememberFolder(replacement);
}

export function forgetFolder(path: string) {
  save(
    favoriteKey,
    favoriteFolders().filter((item) => item !== path),
  );
  removeRecentFolder(path);
}
