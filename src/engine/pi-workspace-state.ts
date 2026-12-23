import type { ChatImage } from "./chat-image";
import type { ChatQuota } from "./chat-quota";
import {
  emptyLoopPlan,
  type LoopPlan,
  type LoopStep,
} from "./iterative-prompt";
import type {
  AssistantAuthor,
  CheckoutSessions,
  LiveSubagent,
  PiDialog,
  TimelineItem,
  Workspace,
} from "./pi-events";

export type AgentTarget = {
  provider: string;
  id: string;
  effort: string;
  speed: string;
};
/** Leaf helpers an orchestrator or case may start; `max` counts new helpers per run, 0 means no limit. */
export type AgentSubagent = Omit<AgentTarget, "speed"> & {
  speed?: string;
  max: number;
};
/** A target that may start subagents; absent `subagent` means off. */
export type AgentRole = AgentTarget & { subagent?: AgentSubagent };
export type AgentCase = AgentRole & {
  name: string;
  description: string;
  /** A validator receives all earlier reports on its route unless filtered; [] sends none. */
  dependsOn?: string[];
  /** Flow cases only; absent means stop at a provider usage limit. */
  onQuota?: { kind: "wait" } | { kind: "fallback"; target: AgentTarget };
};
/** One assignable agent, its ordered validators, and its optional next agent by name. */
export type AgentRoute = { agent: string; validators: string[]; next?: string };
export type AgentProfile = {
  id: string;
  name: string;
  orchestrator: AgentRole;
  cases: AgentCase[];
  flow?: { routes: AgentRoute[]; unlinkedValidators?: string[] };
};

export type ModelSettings = {
  agents: AgentProfile[];
  activeAgentId: string | null;
  skills: { name: string; description: string }[] | null;
  models: {
    provider: string;
    id: string;
    name: string;
    speeds: string[];
    efforts: string[];
    contextWindow: number;
    minimumContextWindow: number;
    contextLimit: number | null;
    supportsImages?: boolean;
    cost?: { input: number; output: number };
  }[];
  active: { provider: string; id: string } | null;
  choiceExplanation?: string;
  fallbackWarning?: string;
  ultrafastUnverified?: boolean;
  activeContextWindow: number | null;
  supportsImages: boolean;
  efforts: string[];
  effort: string;
  speed: string;
};

export type ModelSettingsChange =
  | { kind: "agent"; id: string }
  | { kind: "saveAgent"; agent: AgentProfile }
  | { kind: "deleteAgent"; id: string }
  | {
      kind: "model";
      provider: string;
      id: string;
      effort?: string | undefined;
      speed?: string | undefined;
    }
  | { kind: "effort"; level: string }
  | { kind: "speed"; speed: string }
  | { kind: "context"; provider: string; id: string; tokens: number | null };

export const effortOrder = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

export function formatEffort(level: string): string {
  if (level === "off") return "Instant";
  if (level === "xhigh") return "Extra High";
  return level.charAt(0).toUpperCase() + level.slice(1);
}

export type ProviderEntry = {
  id: string;
  name: string;
  canConnect: boolean;
  origin?: "managed" | "pi" | "external";
  /** When the sign-in expires (ISO 8601), for providers that report it. */
  loginExpiresAt?: string;
};

type ProviderAuth = {
  attempt: symbol;

  message: string;
  url?: string | undefined;
  code?: string | undefined;
  starting?: boolean;
  cancelling?: boolean;
  goingBack?: boolean;
  path?: ProviderAuthStep[];
  error?: string | undefined;
};

export type ProviderAuthStep = {
  stage: "provider" | "method";
  label: string;
};

export type QueuedPrompt = {
  id: string;
  text: string;
  images: ChatImage[];
  /** Separate messages merged into this one steer. */
  parts?: QueuedPrompt[];
};

export type SessionView = {
  modelSettings: ModelSettings | null;
  modelSettingsError: string | null;
  providerAuth: ProviderAuth | null;
  session: {
    id: string;
    processId: string;
    connected: boolean;
    idleDisconnect?: boolean;
    ready: boolean;
    setup: boolean;
    resumed: boolean;
    temporary: boolean;
  } | null;
  items: TimelineItem[];
  historyParts: unknown[][] | null;
  sessionTokens: number | null;
  contextTokens: number | null;
  compacting: boolean;
  afterCompact: Extract<
    ModelSettingsChange,
    { kind: "model" | "agent" }
  > | null;
  autoCompaction: "running" | "finished" | "failed" | "cancelled" | null;
  lastMessageAt: number | null;
  /** When the user last sent a message; the session list orders by this only. */
  lastUserMessageAt: number;
  unread: boolean;
  blocks: Record<number, string>;
  liveAuthor: AssistantAuthor | null;
  draft: string;
  draftImages: ChatImage[];
  /** When the user last edited the draft; orders the session list's Drafts group. */
  draftedAt: number;
  queue: QueuedPrompt[];
  recoveredQueue: QueuedPrompt[];
  /** Queued item being edited; `held` records a skipped auto-send. */
  queueEdit: { id: string; held: boolean } | null;
  steeringId: string | null;
  /** Steers Pi accepted but has not delivered to the model yet. */
  steered: QueuedPrompt[];
  /** Pulling undelivered steers back from Pi; `edit` names the steer to reopen, otherwise they merge into `steeringId`. */
  recall: { id: string; edit?: string } | null;
  /** The run is stopping so the pending steers can be sent as the next prompt. */
  sendNow: boolean;
  loopPlan: LoopPlan;
  /** The model or agent of the last sent message; a cached chat returns to it. */
  sentModel: Extract<ModelSettingsChange, { kind: "model" | "agent" }> | null;
  run: {
    prompt: string;
    images?: ChatImage[];
    firstItem: number;
    queuedId?: string;
    loop?: LoopStep;
    continuingQuota?: boolean;
  } | null;
  agentStarted: boolean;
  stopping: boolean;
  replyError: string | null;
  chatQuota: ChatQuota | null;
  error: string | null;
  notice: {
    message: string;
    urgent: boolean;
    signIn?: boolean;
    loop?: boolean;
  } | null;
  dialogs: PiDialog[];
  /** Live subagents and reconciled repository task outcomes. */
  subagents: LiveSubagent[];
};

type StartArgs = {
  sessionId: string | undefined;
  checkout: string | undefined;
  temporary: boolean;
  oneOff: boolean;
};

export type Model = SessionView & {
  listener: "connecting" | "ready" | "failed";
  listenerError: string | null;
  workspace: Workspace | null;
  providerAvailable: boolean;
  operation:
    | "picker"
    | "checkout"
    | "restore"
    | "start"
    | "settings"
    | "worktree"
    | "session-history"
    | null;

  checkouts: CheckoutSessions[];
  removingWorktrees: string[];
  listing: boolean;
  listError: string | null;
  startError: { args: StartArgs; message: string; setup: boolean } | null;
};

export const emptySession: SessionView = {
  modelSettings: null,
  modelSettingsError: null,
  providerAuth: null,
  session: null,
  items: [],
  historyParts: null,
  sessionTokens: null,
  contextTokens: null,
  compacting: false,
  afterCompact: null,
  autoCompaction: null,
  lastMessageAt: null,
  lastUserMessageAt: 0,
  unread: false,
  blocks: {},
  liveAuthor: null,
  draft: "",
  draftImages: [],
  draftedAt: 0,
  queue: [],
  recoveredQueue: [],
  queueEdit: null,
  steeringId: null,
  steered: [],
  recall: null,
  sendNow: false,
  loopPlan: emptyLoopPlan,
  sentModel: null,
  run: null,
  agentStarted: false,
  stopping: false,
  replyError: null,
  chatQuota: null,
  error: null,
  notice: null,
  dialogs: [],
  subagents: [],
};

export const initial: Model = {
  ...emptySession,
  listener: "connecting",
  listenerError: null,
  workspace: null,
  providerAvailable: false,
  operation: null,

  checkouts: [],
  removingWorktrees: [],
  listing: false,
  listError: null,
  startError: null,
};

// emptySession is typed as a complete SessionView, so its keys list every field.
const sessionKeys = Object.keys(emptySession) as (keyof SessionView)[];

export function sessionView(state: SessionView): SessionView {
  return Object.fromEntries(
    sessionKeys.map((key) => [key, state[key]]),
  ) as SessionView;
}

// The sidebar lists the open checkout even before its sessions load.
export function activeSessionInfo(
  state: Model,
  session: SessionView["session"],
) {
  const { workspace } = state;
  const checkouts =
    state.checkouts.length || !workspace
      ? state.checkouts
      : [{ root: workspace.root, branch: workspace.branch, sessions: [] }];
  const summary = checkouts
    .find((checkout) => checkout.root === workspace?.root)
    ?.sessions.find((item) => item.id === session?.id);
  const title =
    summary?.title.trim() ||
    (session ? (workspace ? "New session" : "One-off session") : "ARMETIQ");
  return { checkouts, title };
}

export function recoverPrompt(
  state: SessionView,
): Pick<SessionView, "draft" | "draftImages" | "queue"> {
  const { run, draft, draftImages, queue } = state;
  if (
    !run?.prompt ||
    run.loop ||
    state.items
      .slice(run.firstItem)
      .some((item) => item.kind === "message" && item.role === "user")
  )
    return { draft, draftImages, queue };
  if (!run.queuedId && !draft && !draftImages.length)
    return { draft: run.prompt, draftImages: run.images ?? [], queue };
  return {
    draft,
    draftImages,
    queue: [
      {
        id: run.queuedId ?? crypto.randomUUID(),
        text: run.prompt,
        images: run.images ?? [],
      },
      ...queue,
    ],
  };
}

/** Pending agent questions stay with their session, so they don't block switching. */
export function canChangeSession(state: Model): boolean {
  return state.listener === "ready" && !state.operation && !state.providerAuth;
}

export function canUseSession(state: Model): boolean {
  return (
    canChangeSession(state) &&
    !state.compacting &&
    !state.run &&
    !state.dialogs.length
  );
}

export function isBlankSession(state: Model, checkout?: string): boolean {
  const { session, run, items, workspace } = state;
  return Boolean(
    session?.connected &&
      session.ready &&
      !session.setup &&
      !session.resumed &&
      !run &&
      !items.length &&
      !state.draft.trim() &&
      !state.draftImages.length &&
      !state.queue.length &&
      (!checkout || checkout === workspace?.root),
  );
}

export function canConnectProvider(state: Model): boolean {
  return Boolean(
    state.session?.connected && state.session.ready && canUseSession(state),
  );
}

export function canCompose(state: Model): boolean {
  // A failed settings fetch should not prevent an established session from using its model.
  return Boolean(
    state.session?.connected &&
      state.session.ready &&
      !state.session.setup &&
      canChangeSession(state) &&
      !state.compacting &&
      !state.afterCompact &&
      !state.dialogs.length &&
      (state.modelSettings
        ? state.modelSettings.active
        : state.modelSettingsError),
  );
}
