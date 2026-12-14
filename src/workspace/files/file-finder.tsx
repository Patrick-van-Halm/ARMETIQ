import { invoke } from "@tauri-apps/api/core";
import { File, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandDialog,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { InlineError } from "@/components/ui/inline-error";
import type { FileLocation } from "./file-position";

type Hit = { path: string; line?: number; preview?: string };
type Result = { hits: Hit[]; omitted: string[]; limited: boolean };
type Response = { term: string; result?: Result; error?: string };
export type FinderMode = "paths" | "contents";

export function FileFinder({
  workspaceRoot,
  stackMember,
  mode,
  setMode,
  recent,
  onOpen,
}: {
  workspaceRoot: string;
  stackMember: string | null;
  mode: FinderMode;
  setMode: (mode: FinderMode | null) => void;
  recent: string[];
  onOpen: (path: string, location?: FileLocation) => void;
}) {
  const [query, setQuery] = useState("");
  const [response, setResponse] = useState<Response>();
  const term = query.trim();
  const contents = mode === "contents";
  useEffect(() => {
    if (!term) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void invoke<Result>("search_workspace_files", {
        workspaceRoot,
        stackMember,
        query: term,
        contents,
      }).then(
        (result) => active && setResponse({ term, result }),
        (error: unknown) =>
          active && setResponse({ term, error: String(error) }),
      );
    }, 160);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [term, workspaceRoot, stackMember, contents]);

  const shown = response?.term === term ? response : undefined;
  const hits: Hit[] = term
    ? (shown?.result?.hits ?? [])
    : contents
      ? []
      : recent
          .filter((path) => !stackMember || path.startsWith(`${stackMember}/`))
          .map((path) => ({ path }));
  const title = contents ? "Search workspace text" : "Quick open";
  return (
    <CommandDialog
      open
      onOpenChange={(open) => {
        if (!open) setMode(null);
      }}
      title={title}
      description="Use the arrow keys to choose a file and Enter to open it."
    >
      <Command shouldFilter={false} loop label={title}>
        <div className="flex items-center gap-1 border-b border-border px-2 py-1">
          <Button
            size="sm"
            variant={contents ? "ghost" : "secondary"}
            aria-pressed={!contents}
            onClick={() => setMode("paths")}
          >
            <File aria-hidden="true" /> Quick open
          </Button>
          <Button
            size="sm"
            variant={contents ? "secondary" : "ghost"}
            aria-pressed={contents}
            onClick={() => setMode("contents")}
          >
            <Search aria-hidden="true" /> Search text
          </Button>
        </div>
        <CommandInput
          value={query}
          onValueChange={setQuery}
          maxLength={200}
          placeholder={
            contents ? "Search text in files…" : "Type a file name or path…"
          }
        />
        <CommandList>
          {shown?.error && (
            <div className="p-2">
              <InlineError
                compact
                message="Could not search files."
                detail={shown.error}
              />
            </div>
          )}
          {!shown?.error && hits.length === 0 && (
            <p
              role="status"
              className="px-3 py-5 text-center text-sm text-muted-foreground"
            >
              {term
                ? shown
                  ? "No matches found."
                  : "Searching…"
                : contents
                  ? "Enter the text you want to find."
                  : "No recent files yet."}
            </p>
          )}
          {hits.length > 0 && (
            <CommandGroup heading={term ? undefined : "Recent files"}>
              {hits.map(({ path, line, preview }) => (
                <CommandItem
                  key={JSON.stringify([path, line])}
                  value={JSON.stringify([path, line])}
                  onSelect={() => {
                    onOpen(
                      path,
                      line === undefined
                        ? undefined
                        : { start: line, end: line },
                    );
                    setMode(null);
                  }}
                >
                  <File className="text-muted-foreground" aria-hidden="true" />
                  <div className="min-w-0">
                    <div className="truncate font-mono text-xs">
                      {path}
                      {line === undefined ? "" : `:${line}`}
                    </div>
                    {preview && (
                      <p className="truncate text-xs text-muted-foreground">
                        {preview}
                      </p>
                    )}
                  </div>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
        </CommandList>
        {shown?.result?.limited || shown?.result?.omitted.length ? (
          <p className="border-t border-border p-2 text-xs text-muted-foreground">
            {shown.result.limited &&
              "Search hit a limit. Narrow your search for more results. "}
            {shown.result.omitted.length > 0 &&
              "Select a remote project to search its files."}
          </p>
        ) : null}
      </Command>
    </CommandDialog>
  );
}
