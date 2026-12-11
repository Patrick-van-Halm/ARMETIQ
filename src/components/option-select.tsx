import { cn } from "cn";
import { HoverCard } from "@/components/ui/hover-card";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export type SelectOption = {
  value: string;
  label: string;
  disabled?: boolean | undefined;
  /** Options sharing a group render under its heading. */
  group?: string | undefined;
};

// Radix reserves "" to mean "nothing selected", so an option meaning "follow another
// setting" stores "" through this stand-in.
const emptyValue = "__empty__";
const toItem = (value: string) => (value === "" ? emptyValue : value);
const fromItem = (value: string) => (value === emptyValue ? "" : value);

/** A shadcn Select built from a flat option list, for the app's plain dropdowns. */
export function OptionSelect({
  id,
  label,
  value,
  options,
  placeholder,
  disabled,
  hoverNote,
  className,
  size = "default",
  onValueChange,
  ...rest
}: {
  id?: string | undefined;
  /** Accessible name when no visible label points at the trigger. */
  label?: string | undefined;
  value: string;
  options: SelectOption[];
  placeholder?: string | undefined;
  disabled?: boolean | undefined;
  hoverNote?: string | undefined;
  className?: string | undefined;
  size?: "sm" | "default" | undefined;
  onValueChange: (value: string) => void;
  "data-initial-focus"?: boolean | undefined;
}) {
  const known = options.some((option) => option.value === value);
  const groups = [...new Set(options.map((option) => option.group))];
  const item = (option: SelectOption) => (
    <SelectItem
      key={option.value}
      value={toItem(option.value)}
      disabled={option.disabled}
    >
      {option.label}
    </SelectItem>
  );
  return (
    <Select
      // An unknown value shows the placeholder rather than a stale choice.
      value={known ? toItem(value) : ""}
      disabled={disabled}
      onValueChange={(next) => onValueChange(fromItem(next))}
    >
      <HoverCard content={hoverNote}>
        <SelectTrigger
          id={id}
          aria-label={label}
          size={size}
          data-initial-focus={rest["data-initial-focus"] ? "" : undefined}
          className={cn("w-full min-w-0", className)}
        >
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
      </HoverCard>
      <SelectContent position="popper">
        {groups.map((group) =>
          group === undefined ? (
            options.filter((option) => option.group === undefined).map(item)
          ) : (
            <SelectGroup key={group}>
              <SelectLabel>{group}</SelectLabel>
              {options.filter((option) => option.group === group).map(item)}
            </SelectGroup>
          ),
        )}
      </SelectContent>
    </Select>
  );
}
