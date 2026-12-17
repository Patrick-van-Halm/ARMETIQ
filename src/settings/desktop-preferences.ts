import { invoke } from "@tauri-apps/api/core";

const unrestrictedKey = "armetiq:unrestricted-access";
const confirmOneOffCloseKey = "confirm-one-off-close";
const portablePreferenceKeys = [
  "desktop:attention",
  "desktop:finished",
  "desktop:failure",
  "desktop:names",
  "desktop:scale",
  "desktop:startup",
  "desktop:quiet-start",
  "desktop:quiet-end",
  confirmOneOffCloseKey,
  "armetiq:auto-continue-after-limit",
] as const;
const preferences = new Map<string, string>();
const failedWrites = new Map<string, string>();
const listeners = new Set<() => void>();
let pending = Promise.resolve();
const notify = () => {
  for (const listener of listeners) listener();
};

export const subscribeDesktopPreferences = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const flushDesktopPreferences = () => pending;
export const hasUnsavedDesktopPreferences = () => failedWrites.size > 0;

export function retryDesktopPreferences() {
  for (const [key, value] of failedWrites) desktopPreferences.write(key, value);
}

export function recoverDesktopPreferences(): Promise<void> {
  return invoke("recover_desktop_preferences");
}

export function backupDesktopPreferences(): string {
  const preferences = Object.fromEntries(
    portablePreferenceKeys.flatMap((key) => {
      const value = desktopPreferences.read(key);
      return value !== undefined ? [[key, value]] : [];
    }),
  );
  return JSON.stringify({ version: 1, preferences }, null, 2);
}

export async function restoreDesktopPreferences(text: string): Promise<void> {
  const data: unknown = JSON.parse(text);
  if (
    typeof data !== "object" ||
    data === null ||
    !("version" in data) ||
    data.version !== 1 ||
    !("preferences" in data) ||
    typeof data.preferences !== "object" ||
    data.preferences === null ||
    Array.isArray(data.preferences)
  ) {
    throw new Error("This is not a supported ARMETIQ preferences backup.");
  }
  await replacePortablePreferences(
    Object.fromEntries(Object.entries(data.preferences)),
  );
}

export async function resetPortablePreferences(): Promise<void> {
  await replacePortablePreferences({});
}

async function replacePortablePreferences(values: Record<string, unknown>) {
  const replace = pending.then(async () => {
    const result = await invoke<Record<string, string>>(
      "replace_desktop_preferences",
      { values },
    );
    for (const key of portablePreferenceKeys) {
      const value = result[key];
      if (value === undefined) preferences.delete(key);
      else preferences.set(key, value);
      failedWrites.delete(key);
    }
    notify();
  });
  pending = replace.catch(() => {
    // Restore/reset callers report their own errors; do not block later saves.
  });
  await replace;
}

export async function loadDesktopPreferences(): Promise<void> {
  const values = await invoke<Record<string, string>>(
    "load_desktop_preferences",
  );
  for (const [key, value] of Object.entries(values))
    preferences.set(key, value);
}

export function getUnrestrictedAccess(): boolean {
  return (desktopPreferences.read(unrestrictedKey) ?? "true") === "true";
}

export function setUnrestrictedAccess(value: boolean): void {
  desktopPreferences.write(unrestrictedKey, String(value));
}

export function getConfirmOneOffClose(): boolean {
  return desktopPreferences.read(confirmOneOffCloseKey) !== "false";
}

export function setConfirmOneOffClose(value: boolean): void {
  desktopPreferences.write(confirmOneOffCloseKey, String(value));
}

export const desktopPreferences = {
  read(key: string): string | undefined {
    return preferences.get(key);
  },

  write(key: string, value: string): void {
    preferences.set(key, value);
    notify();
    // Keep writes in UI order even if someone changes the same setting quickly.
    pending = pending.then(async () => {
      try {
        await invoke<void>("write_desktop_preference", { key, value });
        failedWrites.delete(key);
      } catch {
        if (preferences.get(key) === value) failedWrites.set(key, value);
      }
      notify();
    });
  },
};
