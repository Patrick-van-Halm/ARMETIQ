import { OptionSelect } from "@/components/option-select";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { Label } from "../../components/ui/label";

export type HistoryFilter = "all" | "active" | "archived" | "pinned";

const filterOptions: { value: HistoryFilter; label: string }[] = [
  { value: "all", label: "All conversations" },
  { value: "active", label: "Not archived" },
  { value: "archived", label: "Archived" },
  { value: "pinned", label: "Pinned" },
];

function isFilter(value: string): value is HistoryFilter {
  return filterOptions.some((option) => option.value === value);
}

export function HistoryFilters({
  filter,
  content,
  manage,
  onFilterChange,
  onContentChange,
  onManageChange,
}: {
  filter: HistoryFilter;
  content: boolean;
  manage: boolean;
  onFilterChange: (filter: HistoryFilter) => void;
  onContentChange: (content: boolean) => void;
  onManageChange: (manage: boolean) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <OptionSelect
        label="Conversation filter"
        size="sm"
        value={filter}
        options={filterOptions}
        onValueChange={(value) => {
          if (isFilter(value)) onFilterChange(value);
        }}
      />
      <div className="flex items-center gap-2 px-1">
        <Checkbox
          id="history-search-content"
          checked={content}
          onCheckedChange={(checked) => onContentChange(checked === true)}
        />
        <Label
          htmlFor="history-search-content"
          className="font-normal text-muted-foreground"
        >
          Search message text
        </Label>
      </div>
      <Button
        size="sm"
        variant="ghost"
        className="ml-auto"
        aria-pressed={manage}
        onClick={() => onManageChange(!manage)}
      >
        Manage
      </Button>
    </div>
  );
}
