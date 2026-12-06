import { invoke } from "@tauri-apps/api/core";

const preferences = new Map<string, string>();
let pending = Promise.resolve();

export async function loadDesktopPreferences(): Promise<void> {
  const values = await invoke<Record<string, string>>(
    "load_desktop_preferences",
  );
  for (const [key, value] of Object.entries(values))
    preferences.set(key, value);
}

export const desktopPreferences = {
  read(key: string): string | undefined {
    return preferences.get(key);
  },

  write(key: string, value: string): void {
    preferences.set(key, value);
    // Keep writes in UI order even if someone changes the same setting quickly.
    pending = pending
      .then(() => invoke<void>("write_desktop_preference", { key, value }))
      .catch((error: unknown) => {
        console.error("Could not save an ARMETIQ setting:", error);
      });
  },
};
