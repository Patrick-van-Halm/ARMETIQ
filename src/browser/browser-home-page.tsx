import { type FormEvent, useState, useSyncExternalStore } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { desktopPreferences } from "../settings/desktop-preferences";

const key = "armetiq:browser-home-page";
const changed = "armetiq:browser-home-page-changed";

const defaultHomePage = "https://google.com/";

/** The home page address, or "" when the user chose a blank tab. */
export const browserHomePage = () =>
  desktopPreferences.read(key) ?? defaultHomePage;

function subscribe(onChange: () => void) {
  window.addEventListener(changed, onChange);
  return () => window.removeEventListener(changed, onChange);
}

/** Accepts "example.com" or a full http(s) address without sign-in details. */
function normalize(input: string) {
  const text = input.trim();
  if (!text) return "";
  const url = URL.parse(
    /^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `https://${text}`,
  );
  if (
    !url ||
    !/^https?:$/.test(url.protocol) ||
    !url.hostname.includes(".") ||
    url.username ||
    url.password
  )
    return null;
  return url.href;
}

export function BrowserHomePageSetting() {
  const saved = useSyncExternalStore(subscribe, browserHomePage);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState("");

  function save(event?: FormEvent) {
    event?.preventDefault();
    if (draft === null) return;
    const value = normalize(draft);
    if (value === null) {
      setError("Enter a web address such as example.com, or leave it empty.");
      return;
    }
    desktopPreferences.write(key, value);
    window.dispatchEvent(new Event(changed));
    setDraft(null);
    setError("");
  }

  return (
    <form className="mt-4" onSubmit={save}>
      <Label htmlFor="browser-home-page">Home page</Label>
      <p
        id="browser-home-page-help"
        className="mt-1 text-sm text-muted-foreground"
      >
        Opens in new tabs and when a session's browser has no page yet. Leave
        empty for a blank tab.
      </p>
      <Input
        id="browser-home-page"
        type="text"
        inputMode="url"
        placeholder="Blank tab"
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
        aria-describedby={
          error
            ? "browser-home-page-help browser-home-page-error"
            : "browser-home-page-help"
        }
        aria-invalid={Boolean(error)}
        className="mt-2"
        value={draft ?? saved}
        onChange={(event) => {
          setDraft(event.target.value);
          setError("");
        }}
        onBlur={() => save()}
      />
      {error && (
        <p
          id="browser-home-page-error"
          role="alert"
          className="mt-1 text-sm text-destructive"
        >
          {error}
        </p>
      )}
    </form>
  );
}
