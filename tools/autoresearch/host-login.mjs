import { isAbsolute } from "node:path";
import { callVault } from "../../src-tauri/src/provider-auth.js";

// Only the trusted host calls this. No RPC input selects the vault, operation or provider.
export async function loginAccess(read = callVault, env = process.env) {
  const { ARMETIQ_VAULT_EXE: exe, ARMETIQ_CREDENTIAL_DIR: dir, SystemRoot } = env;
  if (!exe || !dir || !SystemRoot || !isAbsolute(exe) || !isAbsolute(dir)) {
    throw new Error("Use ARMETIQ's Windows environment with the installed credential helper.");
  }
  const reply = await read(exe, { op: "read", provider: "openai-codex" }, {
    SystemRoot, ARMETIQ_CREDENTIAL_DIR: dir, ARMETIQ_VAULT_TERRA_READ_ONLY: "1",
  });
  if (reply?.type !== "oauth" || Object.keys(reply).length !== 3 || !Number.isSafeInteger(reply.expires)
    || reply.expires <= Date.now() + 360_000 || typeof reply.access !== "string" || !/^\S{1,16384}$/.test(reply.access)) {
    throw new Error("No valid access-only Codex login. Sign in again in ARMETIQ or update its credential helper.");
  }
  return reply.access;
}
