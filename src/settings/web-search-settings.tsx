import { invoke } from "@tauri-apps/api/core";
import { Check, LoaderCircle } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Input } from "@/components/ui/input";
import { Button } from "../components/ui/button";
import { InlineError } from "../components/ui/inline-error";

const providers = [
  {
    id: "brave",
    name: "Brave Search",
    field: "API key",
    placeholder: "Paste your Brave Search API key",
    help: "api-dashboard.search.brave.com",
  },
  {
    id: "exa",
    name: "Exa",
    field: "API key",
    placeholder: "Paste your Exa API key",
    help: "dashboard.exa.ai",
  },
  {
    id: "tavily",
    name: "Tavily",
    field: "API key",
    placeholder: "Paste your Tavily API key",
    help: "app.tavily.com",
  },
  {
    id: "firecrawl",
    name: "Firecrawl",
    field: "API key",
    placeholder: "Paste your Firecrawl API key",
    help: "Optional search provider; not used for page reading",
  },
  {
    id: "searxng",
    name: "SearXNG",
    field: "Server address",
    placeholder: "http://localhost:8080",
    help: "Self-hosted, with JSON output enabled",
  },
] as const;

type ProviderId = (typeof providers)[number]["id"];

function ProviderRow({
  provider,
  saved,
  onSaved,
}: {
  provider: (typeof providers)[number];
  saved: boolean;
  onSaved: () => void;
}) {
  const id = useId();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(next: string | null) {
    setBusy(true);
    setError(null);
    try {
      await invoke("save_web_search_key", {
        provider: provider.id,
        value: next,
      });
      setValue("");
      onSaved();
    } catch (cause) {
      setError(String(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="p-4">
      <div className="flex min-w-0 items-center justify-between gap-3">
        <h3 className="min-w-0 truncate text-sm font-medium">
          {provider.name}
        </h3>
        {saved && (
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            <Check aria-hidden="true" className="size-3.5" /> Saved
          </span>
        )}
      </div>
      <form
        className="mt-3 flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (value.trim()) void save(value);
        }}
      >
        <label htmlFor={id} className="min-w-0 flex-1 basis-56">
          <span className="mb-1 block text-xs text-muted-foreground">
            {provider.field} · {provider.help}
          </span>
          <Input
            id={id}
            type={provider.id === "searxng" ? "url" : "password"}
            value={value}
            placeholder={
              saved ? "Enter a new value to replace it" : provider.placeholder
            }
            autoComplete="off"
            spellCheck={false}
            maxLength={512}
            className="font-mono"
            onChange={(event) => setValue(event.target.value)}
          />
        </label>
        <Button type="submit" disabled={busy || !value.trim()}>
          {busy && (
            <LoaderCircle
              aria-hidden="true"
              className="animate-spin motion-reduce:animate-none"
            />
          )}
          Save
        </Button>
        {saved && (
          <Button
            variant="outline"
            disabled={busy}
            aria-label={`Remove ${provider.name}`}
            onClick={() => void save(null)}
          >
            Remove
          </Button>
        )}
      </form>
      {error && <InlineError className="mt-3" compact message={error} />}
    </li>
  );
}

export function WebSearchSettings() {
  const [saved, setSaved] = useState<ProviderId[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  function load() {
    invoke<ProviderId[]>("web_search_settings").then(
      (ids) => {
        setSaved(ids);
        setError(null);
      },
      (cause: unknown) => setError(String(cause)),
    );
  }
  useEffect(load, []);

  return (
    <section aria-labelledby="web-search-heading">
      <h2
        id="web-search-heading"
        className="text-lg font-semibold tracking-tight"
      >
        Web search
      </h2>
      <p className="mt-0.5 mb-4 text-sm text-muted-foreground">
        On Windows, ARMETIQ searches DuckDuckGo in an isolated, read-only
        research browser without prompting. No API key is needed. If it can’t
        return results, ARMETIQ tries the configured search providers below, in
        order. Keys are stored in your system credential store and apply to new
        sessions.
      </p>
      {error ? (
        <InlineError
          message={error}
          action={{ label: "Try again", onClick: load }}
        />
      ) : !saved ? (
        <p
          role="status"
          className="flex items-center gap-2 text-sm text-muted-foreground"
        >
          <LoaderCircle
            aria-hidden="true"
            className="size-4 shrink-0 animate-spin motion-reduce:animate-none"
          />
          Loading web search settings…
        </p>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border bg-card">
          {providers.map((provider) => (
            <ProviderRow
              key={provider.id}
              provider={provider}
              saved={saved.includes(provider.id)}
              onSaved={load}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
