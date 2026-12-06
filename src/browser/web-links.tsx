import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/inline-error";
import { Modal } from "@/components/ui/modal";
import { errorText } from "@/engine/pi-events";
import { navigateBrowser } from "./browser-client";

let handler: ((url: string) => void) | null = null;

/** True for http and https links without credentials. */
export function isWebHref(href: string | undefined): href is string {
  const url = href && href.length <= 2048 ? URL.parse(href) : null;
  return Boolean(
    url &&
      (url.protocol === "https:" || url.protocol === "http:") &&
      !url.username &&
      !url.password,
  );
}

/** Asks to open a web link from an agent reply. */
export function openWebLink(url: string) {
  handler?.(url);
}

/** Routes web links to a confirmation; returns the link awaiting it. */
export function useWebLinks() {
  const [pending, setPending] = useState<string>();
  useEffect(() => {
    handler = setPending;
    return () => {
      if (handler === setPending) handler = null;
    };
  }, []);
  return { pending, close: () => setPending(undefined) };
}

/** Confirms a web link before it opens in the Browser tab. */
export function WebLinkPrompt({
  url,
  onClose,
  onShowBrowser,
}: {
  url: string;
  onClose: () => void;
  onShowBrowser: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const external = url.startsWith("https:");

  async function run(action: () => Promise<unknown>, fallback: string) {
    setBusy(true);
    setError("");
    try {
      await action();
      onClose();
    } catch (cause) {
      setError(errorText(cause, fallback));
      setBusy(false);
    }
  }

  return (
    <Modal
      title="Open link"
      open
      onClose={onClose}
      closeDisabled={busy}
      initialFocus="[data-web-link-open]"
      className="w-[min(28rem,calc(100%-2rem))]"
    >
      <form
        className="space-y-3 p-4"
        onSubmit={(event) => {
          event.preventDefault();
          void run(async () => {
            await navigateBrowser(url);
            onShowBrowser();
          }, "Could not open the link in the Browser tab.");
        }}
      >
        <p className="text-sm">Open this link in the Browser tab?</p>
        <p className="max-h-32 overflow-auto wrap-anywhere font-mono text-xs text-muted-foreground">
          {url}
        </p>
        {error && <InlineError message={error} />}
        <div className="flex flex-wrap justify-end gap-2">
          {external && (
            <Button
              type="button"
              variant="ghost"
              className="mr-auto"
              disabled={busy}
              onClick={() =>
                void run(
                  () => invoke("open_external_link", { url }),
                  "Could not open the link.",
                )
              }
            >
              Use system browser
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button data-web-link-open type="submit" disabled={busy}>
            Open
          </Button>
        </div>
      </form>
    </Modal>
  );
}
