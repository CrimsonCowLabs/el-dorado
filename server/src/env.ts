// Helpers for env-only variables (ADR-0010's third tier: not Settings, never in the UI), so
// an empty value means unset: the same rule Settings (config.ts), the .env loader and
// compose's `${KEY:-}` follow. Without it, an empty `API_PORT=` became port 0 and an empty
// contact string an empty User-Agent (eodgooch/OpenTerminal#190). Reads that already treat "" as unset (the
// `Number(...) || default` fetch knobs, truthiness checks on API_KEY) are left as they are.

type Env = NodeJS.ProcessEnv;

/** The variable's value, or undefined when it is unset or empty. Not trimmed. */
export function envString(name: string, env: Env = process.env): string | undefined {
  const value = env[name];
  return value === undefined || value === "" ? undefined : value;
}

/** The variable as a number, or `fallback` when it is unset, blank or not a finite number. */
export function envNumber(name: string, fallback: number, env: Env = process.env): number {
  const value = envString(name, env);
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * Where the API listens. Binds to localhost by default so cloning and running this never
 * exposes an unauthenticated-by-default API to the network. Set API_HOST=0.0.0.0 (and
 * API_KEY + WEB_ORIGIN) to intentionally expose it beyond this machine. An empty API_HOST
 * keeps the default: passed to listen() as "", it would bind every interface.
 */
export function apiListenAddress(env: Env = process.env): { host: string; port: number } {
  return { host: envString("API_HOST", env) ?? "127.0.0.1", port: envNumber("API_PORT", 4000, env) };
}

/** The only browser origin allowed to call this API (CORS). */
export function webOrigin(env: Env = process.env): string {
  return envString("WEB_ORIGIN", env) ?? "http://localhost:3000";
}
