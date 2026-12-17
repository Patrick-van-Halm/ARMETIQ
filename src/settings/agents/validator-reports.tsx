import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import type { AgentRoute } from "../../engine/pi-workspace-state";

export function ValidatorReports({
  validator,
  routes,
  names,
  selected,
  disabled,
  onChange,
}: {
  validator: string;
  routes: AgentRoute[];
  names: ReadonlyMap<string, { name: string }>;
  selected: string[] | undefined;
  disabled: boolean;
  onChange: (keys: string[] | undefined) => void;
}) {
  const sources = [
    ...new Set(
      routes.flatMap(({ agent, validators }) => {
        const index = validators.indexOf(validator);
        return index < 0 ? [] : [agent, ...validators.slice(0, index)];
      }),
    ),
  ];
  const included = selected ?? sources;
  return (
    <fieldset className="space-y-2" disabled={disabled}>
      <legend className="text-sm font-medium">Reports to include</legend>
      <p className="text-xs text-muted-foreground">
        Only reports from this assignment are shared. Leave all unchecked for an
        independent review.
      </p>
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        {sources.map((key) => (
          <Label key={key} className="min-h-8 wrap-anywhere">
            <Checkbox
              disabled={disabled}
              checked={included.includes(key)}
              onCheckedChange={(checked) =>
                onChange(
                  checked
                    ? [...included, key]
                    : included.filter((item) => item !== key),
                )
              }
            />
            {names.get(key)?.name}
          </Label>
        ))}
      </div>
      <Button
        type="button"
        size="xs"
        variant="ghost"
        disabled={disabled}
        onClick={() => onChange(selected === undefined ? [] : undefined)}
      >
        {selected === undefined ? "Clear all" : "Use all earlier reports"}
      </Button>
    </fieldset>
  );
}
