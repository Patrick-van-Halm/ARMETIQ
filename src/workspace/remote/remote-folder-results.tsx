import { ArrowUp, ChevronRight, Folder, House } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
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
}: {
  folders: Folders;
  focus: boolean;
  pending: boolean;
  filter: string;
  onFilterChange: (filter: string) => void;
  browse: (path: string) => Promise<void>;
}) {
  const [showHidden, setShowHidden] = useState(false);
  const results = useRef<HTMLElement>(null);
  const visibleFolders = folders.directories.filter(
    (name) =>
      (showHidden || !name.startsWith(".")) &&
      name.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  useEffect(() => {
    if (focus && folders.path) results.current?.focus();
  }, [folders, focus]);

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
                title={name}
                className="w-full justify-start rounded-none text-left"
                disabled={pending}
                onClick={() =>
                  void browse(`${folders.path.replace(/\/$/, "")}/${name}`)
                }
              >
                <Folder aria-hidden="true" className="text-primary" />
                <span className="min-w-0 flex-1 truncate">{name}</span>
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
