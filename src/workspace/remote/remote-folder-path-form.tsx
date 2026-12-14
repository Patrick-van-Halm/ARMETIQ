import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function RemoteFolderPathForm({
  path,
  pending,
  onChange,
  onSubmit,
}: {
  path: string;
  pending: boolean;
  onChange: (path: string) => void;
  onSubmit: () => void;
}) {
  return (
    <form
      className="space-y-1"
      onSubmit={(event) => {
        event.preventDefault();
        if (!pending) onSubmit();
      }}
    >
      <Label htmlFor="remote-folder-path">Folder path</Label>
      <Input
        id="remote-folder-path"
        value={path}
        placeholder="Home folder"
        aria-describedby="remote-folder-path-hint"
        readOnly={pending}
        onChange={(event) => onChange(event.target.value)}
      />
      <p id="remote-folder-path-hint" className="text-xs text-muted-foreground">
        Press Enter to go to a path.
      </p>
    </form>
  );
}
