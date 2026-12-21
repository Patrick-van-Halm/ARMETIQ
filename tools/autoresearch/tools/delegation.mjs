import { checkout_mcp } from "./delegation/checkout.mjs";
import { repo_steer, repo_work } from "./delegation/repos.mjs";
import { ask_orchestrator, list_agents, subagent } from "./delegation/workers.mjs";

// discovery, execution, efficiency, recovery, discrimination, holdout
export const delegation = { subagent, list_agents, ask_orchestrator, repo_work, repo_steer, checkout_mcp };
