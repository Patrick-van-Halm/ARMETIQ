import { cn } from "cn";
import { ChevronDown, Star } from "lucide-react";
import { type KeyboardEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  type ModelChoice,
  modelKey,
  orderModels,
  toggleFavoriteModel,
  useFavoriteModels,
} from "./favorite-models";

// cmdk needs a non-empty value for the automatic row.
const automaticValue = "__automatic__";

/** A searchable model list grouped by provider, with favorites first. */
export function ModelPicker({
  id,
  models,
  value,
  nameOf,
  automaticLabel,
  label = "Model",
  shortcut,
  hint,
  disabled,
  triggerClassName,
  onChange,
}: {
  id?: string;
  models: ModelChoice[];
  /** The chosen model's key, or "" for the automatic choice or none. */
  value: string;
  nameOf: (provider: string) => string;
  /** Adds a first row, with key "", for a choice that follows another setting. */
  automaticLabel?: string;
  label?: string;
  shortcut?: string;
  /** Extra keyboard help for the footer. */
  hint?: string;
  disabled?: boolean;
  triggerClassName?: string;
  onChange: (model: ModelChoice | null) => void;
}) {
  const favorites = useFavoriteModels();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState("");

  const selected = models.find((model) => modelKey(model) === value);
  const shown = selected?.name ?? automaticLabel ?? label;
  const ordered = orderModels(models, nameOf);
  const favored = ordered.filter((model) =>
    favorites.includes(modelKey(model)),
  );
  const providers = [
    ...new Set(
      ordered
        .filter((model) => !favorites.includes(modelKey(model)))
        .map((model) => model.provider),
    ),
  ];

  function openChange(next: boolean) {
    setOpen(next);
    setQuery("");
    // Start on the current choice, as a native select does.
    setActive(value || (automaticLabel ? automaticValue : ""));
  }

  function choose(model: ModelChoice | null) {
    setOpen(false);
    if ((model ? modelKey(model) : "") !== value) onChange(model);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key.toLowerCase() !== "d" || !event.ctrlKey) return;
    event.preventDefault();
    if (active && active !== automaticValue) toggleFavoriteModel(active);
  }

  const item = (model: ModelChoice, favorite: boolean) => {
    const key = modelKey(model);
    return (
      <CommandItem
        key={key}
        value={key}
        keywords={[model.name, model.id, nameOf(model.provider)]}
        data-checked={key === value}
        title={`${nameOf(model.provider)} · ${model.name}`}
        className="group/model"
        onSelect={() => choose(model)}
      >
        <span className="min-w-0 flex-1 truncate">
          {model.name}
          {favorite && <span className="sr-only"> (favorite)</span>}
        </span>
        {favorite && (
          <span className="shrink-0 truncate text-xs text-muted-foreground">
            {nameOf(model.provider)}
          </span>
        )}
        {/* Keyboard users toggle this with Ctrl+D on the highlighted row. */}
        <button
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          title={`${favorite ? "Remove from" : "Add to"} favorites (Ctrl+D)`}
          className={cn(
            "pointer-events-auto flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md hover:bg-background/60",
            favorite
              ? "text-warning"
              : "text-muted-foreground opacity-0 group-data-selected/model:opacity-100 hover:text-foreground",
          )}
          onPointerDown={(event) => event.preventDefault()}
          onClick={(event) => {
            event.stopPropagation();
            toggleFavoriteModel(key);
          }}
        >
          <Star className={cn("size-3.5", favorite && "fill-current")} />
        </button>
      </CommandItem>
    );
  };

  return (
    <Popover open={open} onOpenChange={openChange}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          variant="outline"
          aria-label={`${label}: ${shown}`}
          title={shortcut ? `${label} (${shortcut})` : label}
          disabled={disabled}
          className={cn(
            "w-full min-w-0 justify-between px-2.5 font-normal",
            triggerClassName,
          )}
        >
          <span className="min-w-0 truncate">{shown}</span>
          <ChevronDown aria-hidden="true" className="opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-80 max-w-[calc(100vw-1rem)] gap-0 p-0"
        aria-label={`Choose ${label.toLowerCase()}`}
        onEscapeKeyDown={(event) => {
          // Escape clears a search before it closes the list.
          if (!query) return;
          event.preventDefault();
          setQuery("");
        }}
      >
        <Command value={active} onValueChange={setActive} onKeyDown={onKeyDown}>
          <CommandInput
            aria-label="Search models"
            placeholder="Search models…"
            value={query}
            onValueChange={setQuery}
          />
          <CommandList className="max-h-[min(22rem,50dvh)]">
            <CommandEmpty>No models match your search.</CommandEmpty>
            {automaticLabel && (
              <CommandGroup>
                <CommandItem
                  value={automaticValue}
                  keywords={[automaticLabel]}
                  data-checked={value === ""}
                  onSelect={() => choose(null)}
                >
                  {automaticLabel}
                </CommandItem>
              </CommandGroup>
            )}
            {favored.length > 0 && (
              <CommandGroup heading="Favorites">
                {favored.map((model) => item(model, true))}
              </CommandGroup>
            )}
            {providers.map((provider) => (
              <CommandGroup key={provider} heading={nameOf(provider)}>
                {ordered
                  .filter(
                    (model) =>
                      model.provider === provider &&
                      !favorites.includes(modelKey(model)),
                  )
                  .map((model) => item(model, false))}
              </CommandGroup>
            ))}
          </CommandList>
          <p className="border-t border-border px-3 py-1.5 text-[0.7rem] text-muted-foreground">
            Enter to choose · Ctrl+D to favorite
            {hint && ` · ${hint}`}
          </p>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
