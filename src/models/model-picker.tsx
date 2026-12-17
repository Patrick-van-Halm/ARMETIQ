import { cn } from "cn";
import { ChevronDown, LoaderCircle, Star } from "lucide-react";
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
import { HoverCard } from "@/components/ui/hover-card";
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
import {
  refreshModelsInBackground,
  useModelsRefreshing,
} from "./model-refresh";

// cmdk needs a non-empty value for the automatic row.
const automaticValue = "__automatic__";

function modelDetails(model: ModelChoice) {
  const context = model.contextLimit ?? model.contextWindow;
  const price = model.cost
    ? `$${model.cost.input} in / $${model.cost.output} out per 1M tokens (published API rates)`
    : null;
  return [
    context > 0 ? `${context.toLocaleString()} token context` : null,
    model.supportsImages ? "Image input" : null,
    model.efforts.some((level) => level !== "off")
      ? "Adjustable reasoning"
      : null,
    price,
  ]
    .filter(Boolean)
    .join(" · ");
}
const agentValue = (id: string) => `__agent__${id}`;

/** A searchable model list grouped by provider, with favorites first. */
export function ModelPicker({
  id,
  models,
  value,
  agents,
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
  agents?: {
    options: { id: string; name: string }[];
    activeId: string | null;
    onSelect: (id: string) => void;
  };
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
  const refreshing = useModelsRefreshing();

  const selected = models.find((model) => modelKey(model) === value);
  const selectedAgent = agents?.options.find(
    ({ id }) => id === agents.activeId,
  );
  const hasAgents = Boolean(agents?.options.length);
  const choosingLabel = hasAgents ? "Model or agent" : label;
  const shown =
    selectedAgent?.name ?? selected?.name ?? automaticLabel ?? label;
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
    // New or removed models show up while the list is open.
    if (next) refreshModelsInBackground();
    // Start on the current choice, as a native select does.
    setActive(
      selectedAgent
        ? agentValue(selectedAgent.id)
        : value || (automaticLabel ? automaticValue : ""),
    );
  }

  function choose(model: ModelChoice | null) {
    setOpen(false);
    if (agents?.activeId || (model ? modelKey(model) : "") !== value)
      onChange(model);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key.toLowerCase() !== "d" || !event.ctrlKey) return;
    event.preventDefault();
    if (models.some((model) => modelKey(model) === active))
      toggleFavoriteModel(active);
  }

  const item = (model: ModelChoice, favorite: boolean) => {
    const key = modelKey(model);
    const details = modelDetails(model);
    return (
      <HoverCard
        key={key}
        content={[nameOf(model.provider), model.name, details]
          .filter(Boolean)
          .join(" · ")}
      >
        <CommandItem
          value={key}
          keywords={[model.name, model.id, nameOf(model.provider)]}
          data-checked={!agents?.activeId && key === value}
          className="group/model"
          onSelect={() => choose(model)}
        >
          <span className="min-w-0 flex-1 truncate">
            {model.name}
            {details && (
              <span className="block truncate text-xs text-muted-foreground">
                {details}
              </span>
            )}
            {favorite && <span className="sr-only"> (favorite)</span>}
          </span>
          {favorite && (
            <span className="shrink-0 truncate text-xs text-muted-foreground">
              {nameOf(model.provider)}
            </span>
          )}
          {/* Keyboard users toggle this with Ctrl+D on the highlighted row. */}
          <HoverCard
            content={
              <>
                {favorite ? "Remove from favorites" : "Add to favorites"}{" "}
                <span className="font-normal text-muted-foreground">
                  Ctrl+D
                </span>
              </>
            }
            align="end"
          >
            <button
              type="button"
              tabIndex={-1}
              aria-hidden="true"
              className={cn(
                " pointer-events-auto relative flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md hover:bg-background/60",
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
          </HoverCard>
        </CommandItem>
      </HoverCard>
    );
  };

  return (
    <Popover open={open} onOpenChange={openChange}>
      <HoverCard
        content={shortcut ? `${choosingLabel} (${shortcut})` : choosingLabel}
      >
        <PopoverTrigger asChild>
          <Button
            id={id}
            variant="outline"
            aria-label={`${selectedAgent ? "Agent" : choosingLabel}: ${shown}`}
            aria-keyshortcuts={shortcut?.replace("Ctrl+", "Control+")}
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
      </HoverCard>
      <PopoverContent
        align="start"
        className="w-80 max-w-[calc(100vw-1rem)] gap-0 p-0"
        aria-label={`Choose ${choosingLabel.toLowerCase()}`}
        onEscapeKeyDown={(event) => {
          // Escape clears a search before it closes the list.
          if (!query) return;
          event.preventDefault();
          setQuery("");
        }}
      >
        <Command value={active} onValueChange={setActive} onKeyDown={onKeyDown}>
          <CommandInput
            aria-label={
              hasAgents ? "Search models and agents" : "Search models"
            }
            aria-keyshortcuts="Control+D"
            placeholder={
              hasAgents ? "Search models and agents…" : "Search models…"
            }
            value={query}
            onValueChange={setQuery}
          />
          <CommandList className="max-h-[min(22rem,50dvh)]">
            <CommandEmpty>
              {hasAgents
                ? "No models or agents match your search."
                : "No models match your search."}
            </CommandEmpty>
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
            {agents && hasAgents && (
              <CommandGroup heading="Saved agents">
                {agents.options.map(({ id, name }) => (
                  <CommandItem
                    key={id}
                    value={agentValue(id)}
                    keywords={[name]}
                    data-checked={id === agents.activeId}
                    onSelect={() => {
                      setOpen(false);
                      if (id !== agents.activeId) agents.onSelect(id);
                    }}
                  >
                    <span className="min-w-0 flex-1 truncate" title={name}>
                      {name}
                    </span>
                  </CommandItem>
                ))}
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
          <div className="flex items-start gap-2 border-t border-border px-3 py-1.5 text-[0.7rem] text-muted-foreground">
            <p className="min-w-0 flex-1">
              Enter to choose · Ctrl+D to favorite{hasAgents && " a model"}
              {hint && ` · ${hint}`}
            </p>
            <span
              role="status"
              className="flex shrink-0 items-center gap-1 empty:hidden"
            >
              {refreshing && (
                <>
                  <LoaderCircle
                    aria-hidden="true"
                    className="size-3 animate-spin motion-reduce:animate-none"
                  />
                  Updating models…
                </>
              )}
            </span>
          </div>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
