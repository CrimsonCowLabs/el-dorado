export type ProviderStats = {
  name: string;
  ok: number;
  failed: number;
  lastLatencyMs: number | null;
  avgLatencyMs: number | null;
  lastError: string | null;
  lastSuccess: string | null;
  /** When its last call failed, so a provider that answered once but fails now shows as failing. */
  lastFailure: string | null;
};

const stats = new Map<string, ProviderStats>();

function getStats(name: string): ProviderStats {
  let s = stats.get(name);
  if (!s) {
    s = { name, ok: 0, failed: 0, lastLatencyMs: null, avgLatencyMs: null, lastError: null, lastSuccess: null, lastFailure: null };
    stats.set(name, s);
  }
  return s;
}

/** Run fn while recording latency/health for the named provider. */
export async function tracked<T>(provider: string, fn: () => Promise<T>): Promise<T> {
  const s = getStats(provider);
  const t0 = Date.now();
  try {
    const result = await fn();
    const ms = Date.now() - t0;
    s.ok++;
    s.lastLatencyMs = ms;
    s.avgLatencyMs = s.avgLatencyMs === null ? ms : Math.round(s.avgLatencyMs * 0.8 + ms * 0.2);
    s.lastSuccess = new Date().toISOString();
    return result;
  } catch (err) {
    s.failed++;
    s.lastError = err instanceof Error ? err.message : String(err);
    s.lastFailure = new Date().toISOString();
    throw err;
  }
}

/**
 * Try each provider in order; return the first success. When every provider
 * fails, the thrown error names each one's failure: logging only the last
 * provider's error hid which upstream was actually the problem (e.g. Yahoo
 * cooling down behind a "finnhub 403" log line).
 */
export async function withFallback<T>(attempts: Array<[string, () => Promise<T>]>): Promise<T> {
  if (attempts.length === 0) throw new Error("no providers configured");
  const errors: string[] = [];
  for (const [name, fn] of attempts) {
    try {
      return await tracked(name, fn);
    } catch (err) {
      errors.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  throw new Error(errors.join(" | "));
}

export function allStats(): ProviderStats[] {
  return [...stats.values()];
}
