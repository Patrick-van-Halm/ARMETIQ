import { ArrowUp, ChevronRight, Folder, FolderPlus, House } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { ExtendingText } from "@/components/ui/extending-text";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "../../components/ui/button";

export type Folders = { path: string; directories: string[] };

export function RemoteFolderResults({
  folders,
  focus,
  pending,
  filter,
  onFilterChange,
  browse,
  createFolder,
}: {
  folders: Folders;
  focus: boolean;
  pending: boolean;
  filter: string;
  onFilterChange: (filter: string) => void;
  browse: (path: string) => Promise<void>;
  createFolder: (parent: string, name: string) => Promise<void>;
}) {
  const [showHidden, setShowHidden] = useState(false);
  const [naming, setNaming] = useState<Folders | null>(null);
  const [name, setName] = useState("");
  const nameInput = useRef<HTMLInputElement>(null);
  const newFolderButton = useRef<HTMLButtonElement>(null);
  const namingCurrentFolder = naming === folders;
  const folderName = name.trim();
  const invalidName =
    /[\\/]/.test(folderName) || folderName === "." || folderName === "..";
  const results = useRef<HTMLElement>(null);
  const visibleFolders = folders.directories.filter(
    (name) =>
      (showHidden || !name.startsWith(".")) &&
      name.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  useEffect(() => {
    if (focus && folders.path) results.current?.focus();
  }, [folders, focus]);

  useEffect(() => {
    if (namingCurrentFolder) nameInput.current?.focus();
  }, [namingCurrentFolder]);

  function cancelCreate() {
    setNaming(null);
    newFolderButton.current?.focus();
  }

  function create() {
    if (!pending && folderName && !invalidName) {
      void createFolder(folders.path, folderName);
    }
  }

  return (
    <section
      ref={results}
      aria-label="Folder results"
      aria-busy={pending}
      tabIndex={-1}
      className="space-y-2 border-t border-border pt-3 focus-visible:-outline-offset-2"
    >
      <div className="flex flex-wrap items-center gap-1">
        <Button
          size="sm"
          variant="ghost"
          disabled={pending || folders.path === "/"}
          onClick={() =>
            void browse(
              folders.path.slice(0, folders.path.lastIndexOf("/")) || "/",
            )
          }
        >
          <ArrowUp aria-hidden="true" /> Parent folder
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={pending}
          onClick={() => void browse("")}
        >
          <House aria-hidden="true" /> Home
        </Button>
        <Button
          ref={newFolderButton}
          size="sm"
          variant="ghost"
          disabled={pending}
          aria-expanded={namingCurrentFolder}
          onClick={() => {
            if (namingCurrentFolder) {
              cancelCreate();
            } else {
              setName("");
              setNaming(folders);
            }
          }}
        >
          <FolderPlus aria-hidden="true" /> New folder
        </Button>
        <div className="ml-auto flex items-center gap-2 px-2">
          <Checkbox
            id="remote-show-hidden"
            checked={showHidden}
            onCheckedChange={(checked) => setShowHidden(checked === true)}
          />
          <Label
            htmlFor="remote-show-hidden"
            className="text-xs font-normal text-muted-foreground"
          >
            Show hidden
          </Label>
        </div>
      </div>
      {namingCurrentFolder && (
        <div className="space-y-1">
          <Label htmlFor="remote-new-folder-name">Folder name</Label>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              ref={nameInput}
              id="remote-new-folder-name"
              className="min-w-32 flex-1"
              autoComplete="off"
              aria-invalid={invalidName}
              aria-describedby={
                invalidName ? "remote-folder-name-error" : undefined
              }
              readOnly={pending}
              value={name}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  event.stopPropagation();
                  create();
                }
              }}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={pending || !folderName || invalidName}
              onClick={create}
            >
              Create folder
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={pending}
              onClick={cancelCreate}
            >
              Cancel
            </Button>
          </div>
          {invalidName && (
            <p
              id="remote-folder-name-error"
              className="text-xs text-destructive"
            >
              Use a single folder name, without slashes, other than . or ..
            </p>
          )}
        </div>
      )}
      <Input
        type="search"
        aria-label="Filter folders"
        placeholder="Filter folders…"
        value={filter}
        onChange={(event) => onFilterChange(event.target.value)}
      />
      {visibleFolders.length > 0 ? (
        <ul
          key={folders.path}
          className="max-h-48 divide-y divide-border overflow-auto rounded-md border border-border"
        >
          {visibleFolders.map((name) => (
            <li key={name}>
              <Button
                size="sm"
                variant="ghost"
                className="w-full justify-start rounded-none text-left"
                disabled={pending}
                onClick={() =>
                  void browse(`${folders.path.replace(/\/$/, "")}/${name}`)
                }
              >
                <Folder aria-hidden="true" className="text-primary" />
                <ExtendingText className="min-w-0 flex-1">{name}</ExtendingText>
                <ChevronRight
                  aria-hidden="true"
                  className="text-muted-foreground"
                />
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p role="status" className="px-2 py-2 text-sm text-muted-foreground">
          {filter.trim()
            ? "No matching folders."
            : folders.directories.length
              ? "Only hidden folders here."
              : "No subfolders."}
        </p>
      )}
    </section>
  );
}
