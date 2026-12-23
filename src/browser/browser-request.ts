import type { PiDialog } from "@/engine/pi-events";
import type { BrowserDiagnostic, BrowserInteraction } from "./browser-client";
import {
  isViewportSize,
  type UserAgentPreset,
  type ViewportPreset,
} from "./browser-emulation-presets";

const diagnostics = [
  "console",
  "network",
  "memory",
  "sources",
  "performance",
] satisfies readonly BrowserDiagnostic[];

export function isBrowserDiagnostic(
  action: string | undefined,
): action is BrowserDiagnostic {
  return diagnostics.some((diagnostic) => diagnostic === action);
}

type BrowserTabLock = "lock" | "release";

export function isBrowserTabLock(
  action: string | undefined,
): action is BrowserTabLock {
  return action === "lock" || action === "release";
}

export type BrowserRequest =
  | { action: "search" | "open" | "new_tab"; input: string }
  | { action: "read"; body?: boolean }
  | { action: "screenshot" | "tabs" | BrowserDiagnostic }
  | { action: BrowserTabLock }
  | { action: "switch_tab" | "close_tab"; tab: number }
  | { action: "emulate"; preview: PreviewRequest | null }
  | { action: BrowserInteraction["action"]; interaction: Interaction };

export type Interaction = Omit<BrowserInteraction, "action">;

type PreviewRequest = {
  viewport: ViewportPreset | string | null;
  userAgentPreset: string | null;
};

function readPreview(input: string): PreviewRequest | null {
  let value: unknown;
  try {
    value = JSON.parse(input);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const fields = new Map<string, unknown>(Object.entries(value));
  const viewportPreset = fields.get("viewportPreset");
  const userAgentPreset = fields.get("userAgentPreset");
  const width = fields.get("width");
  const height = fields.get("height");
  const mobile = fields.get("mobile");
  if (
    [...fields.keys()].some(
      (key) =>
        ![
          "viewportPreset",
          "userAgentPreset",
          "width",
          "height",
          "mobile",
        ].includes(key),
    ) ||
    (viewportPreset !== undefined &&
      (typeof viewportPreset !== "string" || !viewportPreset.trim())) ||
    (userAgentPreset !== undefined &&
      (typeof userAgentPreset !== "string" || !userAgentPreset.trim()))
  )
    return null;
  const ua = userAgentPreset?.trim() ?? null;
  if (width === undefined && height === undefined && mobile === undefined)
    return { viewport: viewportPreset?.trim() ?? null, userAgentPreset: ua };
  if (
    viewportPreset !== undefined ||
    !isViewportSize(width) ||
    !isViewportSize(height) ||
    (mobile !== undefined && typeof mobile !== "boolean")
  )
    return null;
  return {
    viewport: {
      id: "agent-custom",
      name: "Custom viewport",
      width,
      height,
      mobile: mobile ?? false,
    },
    userAgentPreset: ua,
  };
}

function findPreset<T extends { id: string; name: string }>(
  presets: readonly T[],
  query: string,
) {
  const key = query.toLowerCase();
  return (
    presets.find(({ id }) => id.toLowerCase() === key) ??
    presets.find(({ name }) => name.toLowerCase() === key)
  );
}

export function resolvePreview(
  preview: PreviewRequest | null,
  presets: {
    viewports: readonly ViewportPreset[];
    userAgents: readonly UserAgentPreset[];
  },
) {
  if (!preview) return { error: "Invalid browser device preview options." };
  const viewport =
    typeof preview.viewport === "string"
      ? findPreset(presets.viewports, preview.viewport)
      : preview.viewport;
  if (viewport === undefined)
    return {
      error: `Unknown viewport preset: ${preview.viewport}. Choose a preset from Browser settings.`,
    };
  const userAgent = preview.userAgentPreset
    ? findPreset(presets.userAgents, preview.userAgentPreset)
    : null;
  if (userAgent === undefined)
    return {
      error: `Unknown user agent preset: ${preview.userAgentPreset}. Choose a preset from Browser settings.`,
    };
  const dimensions = viewport
    ? `${viewport.name} (${viewport.width} × ${viewport.height} CSS px, ${viewport.mobile ? "mobile" : "desktop"})`
    : "Fit browser pane";
  return {
    viewport,
    userAgent,
    summary: `Viewport: ${dimensions}. User agent: ${userAgent?.name ?? "Browser default"}.`,
  };
}

function readInteraction(input: string): Interaction | null {
  let value: unknown;
  try {
    value = JSON.parse(input);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const fields = new Map(Object.entries(value));
  const interaction: Interaction = {};
  for (const name of ["target", "text"] as const) {
    const field = fields.get(name);
    if (typeof field === "string" && field.length <= 4000)
      interaction[name] = field;
    else if (field !== undefined) return null;
  }
  for (const name of ["x", "y", "index", "pages", "tab"] as const) {
    const field = fields.get(name);
    if (typeof field === "number" && Number.isFinite(field))
      interaction[name] = field;
    else if (field !== undefined) return null;
  }
  return interaction;
}

export function readBrowserRequest(
  dialog: PiDialog | undefined,
): BrowserRequest | null {
  const prefix = "armetiq-browser:";
  if (dialog?.method !== "input" || !dialog.title.startsWith(prefix))
    return null;
  const [action, ...parts] = dialog.title.slice(prefix.length).split(":");
  const input = parts.join(":");
  if (action === "read" && input === "body") return { action, body: true };
  if (action === "emulate") return { action, preview: readPreview(input) };
  if (
    (action === "read" ||
      action === "screenshot" ||
      action === "tabs" ||
      isBrowserTabLock(action) ||
      isBrowserDiagnostic(action)) &&
    !input
  )
    return { action };
  if (
    (action === "switch_tab" || action === "close_tab") &&
    /^[1-9]\d{0,8}$/.test(input)
  )
    return { action, tab: Number(input) };
  if (
    action === "click" ||
    action === "type" ||
    action === "press" ||
    action === "scroll" ||
    action === "select" ||
    action === "show"
  ) {
    const interaction = readInteraction(input);
    return interaction && { action, interaction };
  }
  if (action === "search" && input.trim() && input.length <= 400)
    return { action, input };
  if ((action === "open" || action === "new_tab") && input.length <= 2048) {
    const url = URL.parse(input);
    if (
      url &&
      (url.protocol === "https:" || url.protocol === "http:") &&
      !url.username &&
      !url.password
    ) {
      return { action, input: url.href };
    }
  }
  return null;
}

export function pendingDialogActivity(
  dialog: PiDialog | undefined,
  active: boolean,
) {
  if (!dialog) return undefined;
  if (readBrowserRequest(dialog)) {
    return active || !dialog.browserWaiting
      ? { label: "Using the browser…", waiting: false }
      : {
          label: "Open this chat to continue the browser request",
          waiting: true,
        };
  }
  return { label: "Waiting for your answer", waiting: true };
}

export function browserRequestAutoApproves(
  request: BrowserRequest,
  alwaysAllow: boolean,
) {
  return (
    alwaysAllow || request.action === "show" || isBrowserTabLock(request.action)
  );
}

export function browserRequestNeedsInitialAttention(
  dialog: PiDialog,
  alwaysAllow: boolean,
) {
  const request = readBrowserRequest(dialog);
  if (!request) return true;
  // Preview requests notify only once there is a usable page and valid options.
  return (
    request.action !== "emulate" &&
    !browserRequestAutoApproves(request, alwaysAllow)
  );
}
