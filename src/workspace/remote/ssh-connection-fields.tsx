import { useId } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "../../components/ui/button";
import { Switch } from "../../components/ui/switch";

export type SshConnection = {
  host: string;
  port: string;
  user: string;
  key: string;
  auth: "key" | "password";
  stored: boolean;
};

export function SshConnectionFields({
  connection,
  onChange,
  onAuthChange,
  onBrowseKey,
}: {
  connection: SshConnection;
  onChange: (field: "host" | "port" | "user" | "key", value: string) => void;
  onAuthChange: (useKey: boolean) => void;
  onBrowseKey: () => void;
}) {
  const useKey = connection.auth === "key";
  const fieldId = useId();
  const field = (name: "host" | "port" | "user" | "key", label: string) => (
    <div className="block min-w-0 space-y-1">
      <Label htmlFor={`${fieldId}-${name}`}>{label}</Label>
      <Input
        id={`${fieldId}-${name}`}
        value={connection[name]}
        onChange={(event) => onChange(name, event.target.value)}
        inputMode={name === "port" ? "numeric" : "text"}
        autoComplete="off"
      />
    </div>
  );
  return (
    <>
      <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-2">
        {field("host", "Host")}
        {field("port", "Port")}
      </div>
      <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
        <div className="min-w-32 flex-1">{field("user", "User")}</div>
        <div className="flex h-9 shrink-0 items-center gap-2 text-sm">
          <span className={!useKey ? "font-medium" : "text-muted-foreground"}>
            Password
          </span>
          <Switch
            aria-label="Use SSH key or agent"
            checked={useKey}
            onCheckedChange={onAuthChange}
          />
          <span className={useKey ? "font-medium" : "text-muted-foreground"}>
            Key
          </span>
        </div>
      </div>
      {useKey && (
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-32 flex-1">
            {field("key", "Private key path (optional)")}
          </div>
          <Button variant="outline" onClick={onBrowseKey}>
            Choose key file
          </Button>
        </div>
      )}
    </>
  );
}
