import { history, memory, skills } from "./context/persistence.mjs";
import { docs, loop, mcp } from "./context/reference.mjs";
import { discovery, script } from "./context/routing.mjs";
import { processes, readiness } from "./context/local.mjs";

// discovery, execution, efficiency, recovery, discrimination, holdout
export const context = {
  memory,
  read_session: history,
  read_skill: skills,
  pi_docs: docs,
  mcp_output: mcp,
  armetiq_loop_verdict: loop,
  tool_search: discovery,
  codemode: script,
  wait_for: readiness,
  process_status: processes,
};
