import { desktopPreferences } from "../settings/desktop-preferences";

export function readConversationSetting(key: string): unknown {
  try {
    const value = desktopPreferences.read(`armetiq:conversation:${key}`);
    return value === undefined ? undefined : JSON.parse(value);
  } catch {
    return undefined;
  }
}

export function writeConversationSetting(key: string, value: unknown) {
  const preference = `armetiq:conversation:${key}`;
  const encoded = JSON.stringify(value);
  if (encoded !== undefined && desktopPreferences.read(preference) !== encoded)
    desktopPreferences.write(preference, encoded);
}
