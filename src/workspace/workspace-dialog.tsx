import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { openDialogSelector } from "@/lib/modal";
import { Modal } from "../components/ui/modal";
import {
  emptyConnection,
  RemoteWorkspacePicker,
} from "./remote/remote-workspace-picker";
import { connections } from "./remote/ssh-connections";

type Source = "wsl" | "ssh";

const sources: { id: Source; label: string }[] = [
  { id: "wsl", label: "WSL" },
  { id: "ssh", label: "SSH" },
];

export function WorkspaceDialog({
  open: isOpen,
  onClose,
  onOpenFolder,
}: {
  open: boolean;
  onClose: () => void;
  /** Opens a folder as the workspace and returns an error message on failure. */
  onOpenFolder: (folder: string, initGit?: boolean) => Promise<string | null>;
}) {
  const [chosen, setChosen] = useState<Source | null>(null);
  const [distros, setDistros] = useState<string[] | null>(null);
  const [sshDraft, setSshDraft] = useState(emptyConnection);
  const [sshSelection, setSshSelection] = useState(() =>
    connections().length ? "" : "new",
  );
  useEffect(() => {
    if (!isOpen) return;
    let current = true;
    void invoke<string[]>("wsl_distributions").then(
      (names) => {
        if (current) setDistros(names);
      },
      () => {
        if (current) setDistros([]);
      },
    );
    return () => {
      current = false;
    };
  }, [isOpen]);
  const source =
    chosen ?? (distros === null ? null : distros.length ? "wsl" : "ssh");
  const tabs = sources.filter(
    ({ id }) => id !== "wsl" || distros === null || distros.length > 0,
  );
  // WSL detection can select a different tab or remove the tabs under focus.
  useEffect(() => {
    if (chosen || !source) return;
    const active = document.activeElement;
    if (active !== document.body && active?.getAttribute("role") !== "tab")
      return;
    (
      document.querySelector<HTMLElement>(
        `[data-workspace-source="${source}"]`,
      ) ??
      document.querySelector<HTMLElement>(
        `${openDialogSelector} input, ${openDialogSelector} [role="combobox"]`,
      )
    )?.focus();
  }, [chosen, source]);

  const panel = source ? (
    <RemoteWorkspacePicker
      key={source}
      kind={source}
      distros={distros ?? []}
      open={isOpen}
      draft={sshDraft}
      setDraft={setSshDraft}
      selection={sshSelection}
      setSelection={setSshSelection}
      onOpenFolder={async (folder, initGit) => {
        const failure = await onOpenFolder(folder, initGit);
        if (!failure) onClose();
        return failure;
      }}
    />
  ) : (
    <p role="status" className="text-sm text-muted-foreground">
      Looking for WSL…
    </p>
  );

  return (
    <Modal
      title="Open remote folder"
      open={isOpen}
      onClose={onClose}
      initialFocus='[role="tab"]:not([disabled])'
      className="max-h-[min(44rem,calc(100dvh-2rem))] w-[min(34rem,calc(100vw-2rem))]"
    >
      <div className="min-h-0 overflow-auto p-4 sm:p-6">
        {tabs.length > 1 ? (
          <Tabs
            value={source ?? ""}
            // Initial focus can land on SSH while WSL is still being detected.
            activationMode="manual"
            onValueChange={(value) => {
              const next = tabs.find(({ id }) => id === value);
              if (next) setChosen(next.id);
            }}
            className="gap-4"
          >
            <TabsList aria-label="Remote connection type" className="w-full">
              {tabs.map(({ id, label }) => (
                <TabsTrigger
                  key={id}
                  value={id}
                  data-workspace-source={id}
                  disabled={id === "wsl" && distros === null}
                >
                  {label}
                </TabsTrigger>
              ))}
            </TabsList>
            {source && (
              <TabsContent value={source} aria-label="Remote folder browser">
                {panel}
              </TabsContent>
            )}
          </Tabs>
        ) : (
          panel
        )}
      </div>
    </Modal>
  );
}
