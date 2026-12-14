import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function SshPasswordFields({
  password,
  remember,
  pending,
  onPasswordChange,
  onRememberChange,
}: {
  password: string;
  remember: boolean;
  pending: boolean;
  onPasswordChange: (password: string) => void;
  onRememberChange: (remember: boolean) => void;
}) {
  return (
    <div className="space-y-2">
      <div className="block space-y-1">
        <Label htmlFor="remote-ssh-password">SSH password</Label>
        <Input
          id="remote-ssh-password"
          type="password"
          autoComplete="off"
          value={password}
          readOnly={pending}
          onChange={(event) => onPasswordChange(event.target.value)}
        />
      </div>
      <div className="flex items-center gap-2">
        <Checkbox
          id="remote-remember-password"
          checked={remember}
          disabled={pending}
          onCheckedChange={(checked) => onRememberChange(checked === true)}
        />
        <Label htmlFor="remote-remember-password" className="font-normal">
          Remember password
        </Label>
      </div>
    </div>
  );
}
