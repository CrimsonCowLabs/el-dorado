import type { DailyPriceBar, DailyPriceBarsOptions, DailyPriceBarsResult } from "@crimsoncowlabs/el-dorado-plugin-api";
import { readFreshness } from "./history";

/**
 * A Plugin's `dailyPriceBars` (Plugin API 2.12.0, #147): a symbol's daily Price Bars from
 * `GET /api/daily-history/:symbol`, answered as a DailyPriceBarsResult that never rejects.
 *
 * Paced: every `/api` call from this browser shares one rate limit on the server (240 a minute),
 * and the browser opens only a few connections to it at once, so a Plugin asking for a whole
 * watchlist's histories at once must not use either up. Calls wait in one queue and are sent
 * at most DAILY_PRICE_BARS_PACING.concurrency at a time, starting at least spacingMs apart:
 * at most 120 a minute, half the budget, leaving the rest and most connections to the quotes on
 * screen. The same request asked again while it waits or runs shares the one call.
 */

/** How the reader paces its requests by default. */
export const DAILY_PRICE_BARS_PACING = { concurrency: 2, spacingMs: 500 } as const;

export type DailyPriceBarsReader = (symbol: string, options?: DailyPriceBarsOptions) => Promise<DailyPriceBarsResult>;

type Deps = {
  fetch?: typeof fetch;
  concurrency?: number;
  spacingMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

/** The query's `from`: a date or epoch seconds, as the route takes it; null for anything else. */
function fromParam(from: DailyPriceBarsOptions["from"]): string | null {
  if (from === undefined) return "";
  if (typeof from === "number") return Number.isFinite(from) && from >= 0 ? String(Math.floor(from)) : null;
  return /^\d{4}-\d{2}-\d{2}$/.test(from) ? from : null;
}

function isBar(b: unknown): b is DailyPriceBar {
  if (typeof b !== "object" || b === null) return false;
  const bar = b as Record<string, unknown>;
  return ["time", "open", "high", "low", "close"].every((k) => typeof bar[k] === "number" && Number.isFinite(bar[k]));
}

export function createDailyPriceBarsReader({
  fetch: fetchImpl = (...args) => fetch(...args),
  concurrency = DAILY_PRICE_BARS_PACING.concurrency,
  spacingMs = DAILY_PRICE_BARS_PACING.spacingMs,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = Date.now,
}: Deps = {}): DailyPriceBarsReader {
  const waiting: Array<() => void> = [];
  let running = 0;
  let lastStart = -Infinity;
  let starting = false;
  const inFlight = new Map<string, Promise<DailyPriceBarsResult>>();

  async function startNext(): Promise<void> {
    if (starting) return;
    starting = true;
    try {
      while (running < concurrency && waiting.length > 0) {
        const wait = lastStart + spacingMs - now();
        if (wait > 0) await sleep(wait);
        lastStart = now();
        running++;
        waiting.shift()!();
      }
    } finally {
      starting = false;
    }
  }

  function paced<T>(fn: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      waiting.push(() => {
        // Started now, inside a promise, so a call that throws before returning one frees its slot too.
        new Promise<T>((started) => started(fn()))
          .then(resolve, reject)
          .finally(() => {
            running--;
            void startNext();
          });
      });
      void startNext();
    });
  }

  async function load(symbol: string, from: string): Promise<DailyPriceBarsResult> {
    try {
      const res = await fetchImpl(`/api/daily-history/${encodeURIComponent(symbol)}${from ? `?from=${from}` : ""}`);
      const body: unknown = await res.json().catch(() => undefined);
      if (res.ok && Array.isArray(body)) {
        const bars = body.filter(isBar).map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume ?? 0 }));
        return { status: "ok", symbol, bars, ...readFreshness(res.headers) };
      }
      const answer = (body ?? {}) as { code?: unknown; error?: unknown };
      if (res.status === 404 && answer.code === "no_price_data") return { status: "no_price_data", symbol };
      return { status: "unavailable", symbol, message: typeof answer.error === "string" ? answer.error : `HTTP ${res.status}` };
    } catch (err) {
      return { status: "unavailable", symbol, message: err instanceof Error ? err.message : String(err) };
    }
  }

  return (rawSymbol, options = {}) => {
    const symbol = String(rawSymbol ?? "").trim().toUpperCase();
    const from = fromParam(options.from);
    if (symbol === "" || from === null) {
      return Promise.resolve({
        status: "unavailable",
        symbol,
        message: symbol === "" ? "a symbol is required" : "from must be a date (YYYY-MM-DD) or UTC epoch seconds",
      });
    }
    const key = `${symbol}?${from}`;
    const pending = inFlight.get(key);
    if (pending) return pending;
    const p = paced(() => load(symbol, from)).finally(() => inFlight.delete(key));
    inFlight.set(key, p);
    return p;
  };
}

/** The reader every Plugin's web entry shares, so their requests wait in one queue. */
export const dailyPriceBars: DailyPriceBarsReader = createDailyPriceBarsReader();
