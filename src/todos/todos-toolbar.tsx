import { ListChecks, X } from "lucide-react";
import { OptionSelect } from "@/components/option-select";
import { HoverCard } from "@/components/ui/hover-card";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { todoFilters } from "./todo-list";

export function TodosHeader({
  openCount,
  doneCount,
  onClearDone,
  onClose,
}: {
  openCount: number;
  doneCount: number;
  onClearDone: () => void;
  onClose: () => void;
}) {
  return (
    <div className="flex h-12 shrink-0 items-center gap-1 border-b border-border pr-2 pl-4">
      <h2
        id="todos-heading"
        className="min-w-0 flex-1 truncate text-sm font-semibold"
      >
        Todos
        {openCount > 0 && (
          <span className="ml-1.5 font-normal text-muted-foreground tabular-nums">
            {openCount}
          </span>
        )}
      </h2>
      {doneCount > 0 && (
        <HoverCard content="Remove finished local todos" align="end">
          <Button variant="ghost" size="xs" onClick={onClearDone}>
            <ListChecks aria-hidden="true" /> Clear done
          </Button>
        </HoverCard>
      )}
      <HoverCard
        content={
          <>
            Close{" "}
            <span className="font-normal text-muted-foreground">Ctrl+T</span>
          </>
        }
        align="end"
      >
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Close todos"
          aria-keyshortcuts="Control+T"
          className="relative"
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </Button>
      </HoverCard>
    </div>
  );
}

const filterOptions = Object.entries(todoFilters).map(([value, label]) => ({
  value,
  label,
}));

export function TodoFilterBar({
  search,
  filter,
  onSearch,
  onFilter,
}: {
  search: string;
  filter: string;
  onSearch: (search: string) => void;
  onFilter: (filter: string) => void;
}) {
  return (
    <div className="flex min-w-0 flex-wrap gap-1">
      <Input
        aria-label="Search todos"
        placeholder="Search todos…"
        value={search}
        onChange={(event) => onSearch(event.currentTarget.value)}
        className="min-w-20 flex-1"
      />
      <OptionSelect
        label="Filter todos"
        value={filter}
        options={filterOptions}
        className="w-auto"
        onValueChange={onFilter}
      />
    </div>
  );
}
