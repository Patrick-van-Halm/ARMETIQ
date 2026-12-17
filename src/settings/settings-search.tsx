import { Search } from "lucide-react";
import { useState } from "react";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import type { SettingsTab } from "./settings-dialog";

type Result = {
  name: string;
  tab: SettingsTab;
  terms: string;
  target?: string;
};
const results: Result[] = [
  {
    name: "Desktop, startup and notifications",
    tab: "desktop",
    terms:
      "quiet hours input needed failure finished text size scale zoom appearance restore project windows",
  },
  {
    name: "Unrestricted access",
    tab: "privacy",
    terms: "agent confirmations automatic approval permissions",
  },
  {
    name: "Browser permissions",
    tab: "privacy",
    terms: "permissions allow browser actions sign in privacy approvals",
  },
  {
    name: "Usage limits",
    tab: "providers",
    terms: "auto continue reset usage plan quotas billing credits",
  },
  {
    name: "Connect or manage a provider",
    tab: "providers",
    terms:
      "sign in login logout sign out disconnect credentials api key local custom ollama lm studio account",
  },
  {
    name: "Model defaults and context",
    tab: "providers",
    terms:
      "automatic tokens context limits window memory speed fast reasoning effort refresh pricing model fallback",
  },
  {
    name: "Agent profiles",
    tab: "agents",
    terms: "presets coordinator orchestrator worker model delegation",
  },
  {
    name: "Skills",
    tab: "skills",
    terms: "skill folders instructions plugins abilities overrides repository",
  },
  {
    name: "MCP servers",
    tab: "mcp",
    terms:
      "connectors integrations add server command stdio endpoint external tools json",
  },
  { name: "Web search", tab: "web", terms: "internet sources search engine" },
  {
    name: "Browser",
    tab: "browser",
    terms: "permissions approval viewport device emulation home page",
  },
  {
    name: "Worktrees",
    tab: "worktrees",
    terms: "git branch workspace checkout folder parallel work",
  },
  {
    name: "Worktree project setup",
    tab: "worktrees",
    target: "worktree-project-setup",
    terms:
      "ignored files copy commands hooks after creation before removal stack",
  },
  { name: "Todos", tab: "todos", terms: "issues tasks sync tracker" },
  {
    name: "Run telemetry",
    tab: "privacy",
    terms: "usage data logging privacy token timing diagnostics",
    target: "record-run-telemetry",
  },
  {
    name: "Backup and troubleshooting",
    tab: "about",
    terms:
      "export import restore reset recovery preferences settings storage cleanup logs release notes updates restart tour tips help",
    target: "desktop-maintenance",
  },
];

export function SettingsSearch({
  onSelect,
}: {
  onSelect: (tab: SettingsTab, target?: string) => void;
}) {
  const [query, setQuery] = useState("");
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const matches = terms.length
    ? results.filter(({ name, terms: aliases }) => {
        const haystack = `${name.toLowerCase()} ${aliases}`;
        return terms.every((term) => haystack.includes(term));
      })
    : [];
  const choose = ({ tab, target }: Result) => {
    setQuery("");
    onSelect(tab, target);
  };
  return (
    <div className="space-y-2 border-b border-border px-3 py-2">
      <div className="relative">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          aria-label="Search settings"
          placeholder="Search settings…"
          value={query}
          className="pl-8"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            const first = matches[0];
            if (event.key === "Enter" && first) {
              event.preventDefault();
              choose(first);
            } else if (event.key === "Escape" && query) {
              event.stopPropagation();
              setQuery("");
            }
          }}
        />
      </div>
      {terms.length > 0 &&
        (matches.length ? (
          <ul
            aria-label="Matching settings"
            className="max-h-28 overflow-y-auto"
          >
            {matches.map((result) => (
              <li key={result.name}>
                <Button
                  variant="ghost"
                  size="sm"
                  className="w-full justify-start"
                  onClick={() => choose(result)}
                >
                  {result.name}
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p role="status" className="text-xs text-muted-foreground">
            No matching settings.
          </p>
        ))}
    </div>
  );
}
