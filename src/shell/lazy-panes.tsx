import { lazy } from "react";
import { lazyDialog } from "@/components/ui/deferred-dialog";

export const BrowserPane = lazy(() =>
  import("../browser/browser-pane").then(({ BrowserPane }) => ({
    default: BrowserPane,
  })),
);
export const CodeGraphPane = lazy(() =>
  import("../workspace/code-graph/code-graph-pane").then(
    ({ CodeGraphPane }) => ({ default: CodeGraphPane }),
  ),
);
export const FilesPane = lazy(() =>
  import("../workspace/files/files-pane").then(({ FilesPane }) => ({
    default: FilesPane,
  })),
);
export const FileViewer = lazy(() =>
  import("../workspace/files/file-viewer").then(({ FileViewer }) => ({
    default: FileViewer,
  })),
);
export const ConsolePane = lazy(
  () => import("../workspace/console/console-pane"),
);
export const SettingsDialog = lazyDialog("Settings", () =>
  import("../settings/settings-dialog").then(
    ({ SettingsDialog }) => SettingsDialog,
  ),
);
export const WorkspaceDialog = lazyDialog("Open remote folder", () =>
  import("../workspace/workspace-dialog").then(
    ({ WorkspaceDialog }) => WorkspaceDialog,
  ),
);
export const StackSetup = lazyDialog("New stack", () =>
  import("../workspace/stack/stack-setup").then(({ StackSetup }) => StackSetup),
);

/** Suspense fallback shown while a lazy pane loads. */
export function Opening({ what }: { what: string }) {
  return (
    <p role="status" className="p-4 text-sm text-muted-foreground">
      Opening {what}…
    </p>
  );
}
