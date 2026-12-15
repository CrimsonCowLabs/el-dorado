// Test support only (left out of the build by tsconfig.json): for tests that call routes over
// HTTP behind the real requireApiKey as the first Admin. API_KEY alone acts for no User
// (ADR-0021, #72), so such a call names a Web Session too, as the web proxy does. auth.ts reads
// API_KEY at import time, so this module only imports its types: a test still imports auth.js
// itself, after setting the env, and passes firstAdminSession to its setSessionUserLookup.
import type { SessionUserLookup } from "./auth.js";
import { FIRST_ADMIN_ID } from "./users.js";

/** The Web Session id firstAdminSession answers for. */
export const FIRST_ADMIN_SESSION = "first-admin-session";

/** A session lookup that knows one Web Session, the first Admin's. */
export const firstAdminSession: SessionUserLookup = (sessionId) =>
  sessionId === FIRST_ADMIN_SESSION ? { id: FIRST_ADMIN_ID, role: "admin" } : null;

/** The headers the web proxy sends for the first Admin's Web Session, with `apiKey`. */
export function firstAdminHeaders(apiKey: string): Record<string, string> {
  return { "x-api-key": apiKey, "x-session-id": FIRST_ADMIN_SESSION };
}
