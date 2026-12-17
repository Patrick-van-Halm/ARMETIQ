import { invoke } from "@tauri-apps/api/core";
import { errorText } from "@/engine/pi-events";
import { collectBrowserPage } from "./browser-collect";

let queue = Promise.resolve();
const prefix = "armetiq-research:";

export function handleResearchRequest(
  event: Record<string, unknown>,
  target: { sessionId: string; processId: string },
  profile: string,
  isActive: () => boolean,
) {
  if (
    event.type !== "extension_ui_request" ||
    event.method !== "input" ||
    typeof event.title !== "string" ||
    !event.title.startsWith(prefix) ||
    typeof event.id !== "string"
  )
    return false;

  const request = event.title.slice(prefix.length);
  const requestId = event.id;
  // There is one research view; leave it on the last page for the user to inspect.
  queue = queue
    .then(async () => {
      if (!isActive()) return;
      let result:
        | Awaited<ReturnType<typeof collectBrowserPage>>
        | { error: string };
      try {
        const search = /^lookup:(10|[1-9]):(.{1,400})$/su.exec(request);
        if (search?.[2]?.trim()) {
          result = await collectBrowserPage(
            search[2],
            Number(search[1]),
            isActive,
            profile,
          );
        } else {
          const input = request.slice("scrape:".length);
          const url = input.length <= 2048 ? URL.parse(input) : null;
          if (
            !request.startsWith("scrape:") ||
            (url?.protocol !== "https:" && url?.protocol !== "http:")
          )
            throw new Error(
              "Rendered research requires an HTTP or HTTPS address.",
            );
          result = await collectBrowserPage(
            url.href,
            undefined,
            isActive,
            profile,
          );
        }
      } catch (error) {
        result = {
          error: errorText(error, "Could not read the research page."),
        };
      }
      if (isActive())
        await invoke("answer_pi_dialog", {
          ...target,
          requestId,
          value: JSON.stringify(result),
        });
    })
    .catch((error: unknown) => {
      console.error("Could not send the research response:", error);
    });
  return true;
}
