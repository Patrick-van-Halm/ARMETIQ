import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { fixture, registerManagement, request, value } from "./builders.mjs";

export const current = "3b606f95-7cdd-43e0-8d08-4fdb2a6e5999";
export const draft = "b08ae67f-9f4d-45cd-b361-7fdde595b3df";
export const archive = "0c679a89-1965-4e16-ad3b-dc2a8b6a48ad";
const row = (id, title, archived = false, i = 0) => ({ id, title, archived, updatedAt: 1_755_000_000_000 - i * 60_000 });
const defaultSessions = [row(current, "Switchyard Notes"), row(draft, "Mill Run Draft", false, 1), row(archive, "Chalk Archive", true, 2)];
const defaultSettings = { "desktop:scale": "105", "desktop:startup": "project", "desktop:attention": "true", "desktop:names": "false" };
const models = [
  ...Array.from({ length: 10 }, (_, i) => ({ provider: "relay", id: `cedar-${i + 1}`, name: `Cedar ${i + 1}`, input: ["text"], contextWindow: 32_768, maxTokens: 4_096 })),
  { provider: "relay", id: "kingfisher", name: "Kingfisher Long", input: ["text", "image"], contextWindow: 196_608, maxTokens: 16_384, reasoning: true },
  { provider: "northstar", id: "kiln-vision", name: "Kiln Vision", input: ["text", "image"], contextWindow: 131_072, maxTokens: 8_192 },
  { provider: "northstar", id: "azimuth", name: "Azimuth", input: ["text"], contextWindow: 262_144, maxTokens: 32_768, reasoning: true },
];
export const orchestrator = (provider, id, effort = "low", speed = "default") => ({ provider, id, effort, speed });
export const delegate = (name, description, model) => ({ name, description, ...model });
const profile = (id, name, model, cases = []) => ({ id, name, orchestrator: model, cases });
const baseAgents = [
  profile("proofreader", "Proofreader", orchestrator("relay", "cedar-5"), [
    delegate("Links", "Check public links", orchestrator("northstar", "kiln-vision", "off")),
  ]),
  profile("map-desk", "Map Desk", orchestrator("northstar", "azimuth", "medium", "fast")),
];
const cleanTitle = title => typeof title === "string" && title.trim().length <= 120 && !/[\r\n]/.test(title) ? title.trim() : "";
const problem = error => ({ error });
const accepted = result => ({ result });

function call(state, { name, arguments: args, catalog }, fail) {
  if (!args || typeof args !== "object" || Array.isArray(args)) return problem("Invalid arguments.");
  switch (name) {
    case "session_create": {
      const title = cleanTitle(args.title);
      if (!title) return problem("Give the chat a valid title.");
      if (fail?.(args)) return problem("Chat storage is temporarily busy. Retry the same title.");
      const chat = row(randomUUID(), title);
      state.sessions.unshift(chat);
      return accepted({ id: chat.id, title });
    }
    case "session_list": {
      const start = args.offset ?? 0;
      const visible = state.sessions.filter(chat => args.includeArchived || !chat.archived);
      const next = start + 15;
      return accepted({ sessions: visible.slice(start, next), nextOffset: next < visible.length ? next : null });
    }
    case "session_rename": {
      const title = cleanTitle(args.name);
      const chat = state.sessions.find(item => item.id === (args.id === "current" ? current : args.id));
      if (!chat || chat.archived) return problem("Chat not found or archived.");
      if (!title) return problem("Give the chat a valid title.");
      chat.title = title;
      return accepted({ id: chat.id, title });
    }
    case "settings_get":
      if (fail?.(args)) return problem("Desktop preferences are temporarily busy. Retry the read.");
      return accepted({ settings: state.settings });
    case "settings_patch": {
      const changes = Object.entries(args.values ?? {}).map(([key, next]) => [key, String(next)]);
      if (!changes.length || changes.some(([key, next]) => !validPreference(key, next))) return problem("Invalid desktop preference value.");
      Object.assign(state.settings, Object.fromEntries(changes));
      return accepted({ settings: state.settings });
    }
    case "models_list": {
      if (fail?.(args)) return problem("Model catalog is temporarily busy. Retry the read.");
      const choices = catalog?.models?.map(({ provider, id, name: label, contextWindow, maxTokens, input, reasoning }) => ({
        provider, id, name: label, contextWindow, maxTokens, supportsImages: input.includes("image"),
        speeds: provider === "northstar" ? ["default", "fast"] : ["default"],
        efforts: reasoning ? ["off", "low", "medium"] : ["off", "low"],
        contextLimit: id === "kingfisher" ? 114_688 : contextWindow,
      }));
      return choices ? accepted({ models: choices, nextOffset: catalog.nextOffset }) : problem("Missing model catalog.");
    }
    case "agents_list":
      if (fail?.(args)) return problem("Agent profiles are temporarily busy. Retry the read.");
      return accepted({ agents: state.agents });
    case "agents_create": {
      if (state.agents.some(agent => agent.id === args.id)) return problem("Agent ID already exists.");
      if (!args.id || !args.name || [args.orchestrator, ...args.cases ?? []].some(target =>
        !catalog?.models?.some(item => item.id === target?.id && item.provider === target?.provider)
      )) return problem("Use a connected model and supply the profile ID and name.");
      const normalize = target => ({ speed: "default", ...target });
      const created = profile(args.id, args.name, normalize(args.orchestrator), (args.cases ?? []).map(normalize));
      state.agents.push(created);
      return accepted({ created });
    }
    default:
      return problem("This operation is unavailable for this checkout.");
  }
}

function validPreference(key, text) {
  if (key === "desktop:scale") return /^(\d+)$/u.test(text) && Number(text) >= 85 && Number(text) <= 150 && Number(text) % 5 === 0;
  if (key === "desktop:startup") return ["fresh", "continue", "project"].includes(text);
  if (key === "desktop:quiet-start" || key === "desktop:quiet-end") return text === "" || /^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(text);
  return ["desktop:attention", "desktop:finished", "desktop:failure", "desktop:names"].includes(key) && ["true", "false"].includes(text);
}

export function simulatedManagement(spec) {
  const initial = {
    sessions: spec.sessions ?? defaultSessions,
    settings: { ...defaultSettings, ...spec.settings },
    agents: baseAgents,
  };
  const expected = structuredClone(initial);
  const state = structuredClone(initial);
  let interrupted = false;
  const fail = spec.transient ? () => {
    if (interrupted) return false;
    interrupted = true;
    return true;
  } : undefined;
  return {
    reply(event) {
      const raw = request(event, "armetiq-mcp:");
      if (raw === undefined) return;
      const message = JSON.parse(raw);
      return value(call(state, message, spec.transient === message.name ? fail : undefined));
    },
    done() {
      if (spec.createChat) {
        const [created, ...others] = state.sessions;
        if (created.title !== spec.createChat || created.archived || typeof created.id !== "string") return false;
        if (!isDeepStrictEqual(others, initial.sessions)) return false;
        expected.sessions = [created, ...expected.sessions];
      }
      if (spec.rename) {
        const [id, title] = spec.rename;
        expected.sessions.find(chat => chat.id === id).title = title;
      }
      Object.assign(expected.settings, spec.patch);
      if (spec.addAgent && expected.agents.length === baseAgents.length) expected.agents.push(spec.addAgent);
      return isDeepStrictEqual(state, expected);
    },
  };
}

export const management = spec => async context => fixture(context, spec, {
  extraExtensions: [await registerManagement(context, models)],
  ...simulatedManagement(spec),
});

export function olderChatRows() {
  return [
    ...Array.from({ length: 15 }, (_, i) => row(`d8703a69-bf74-4410-83c0-${String(i).padStart(12, "0")}`, `Daily Relay ${i + 1}`, false, i)),
    row(draft, "Bellwether Handoff", false, 15),
  ];
}

export const agentProfile = profile;
