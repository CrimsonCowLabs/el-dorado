// A Spread Chart's Price Bars (#210): the price-history service, taking a Spread's expression
// wherever it takes a symbol. Each of the Spread's symbols is read through the service as any
// symbol is (fetched, stored and cached as usual, at any Bar Interval), and the Spread's bars
// are worked out from theirs where every symbol has a bar (spreads.ts's spreadBars()). Anything
// else is passed through as it was.

import type { HistoryResult, PriceHistoryService } from "./priceHistory.js";
import type { Candle } from "./providers/yahoo.js";
import { parseChartSymbol, spreadBars, type Spread } from "./spreads.js";

/** The Spread `symbol` is, or else the plain symbol to read: `symbol` itself, or the one it
 * brackets (`(AAPL)`). Throws SpreadError for an expression that can't be read. */
function read(symbol: string): { spread: Spread; plain?: undefined } | { spread?: undefined; plain: string } {
  const parsed = parseChartSymbol(symbol);
  if (parsed.spread) return { spread: parsed.spread };
  return { plain: parsed.symbol === symbol.trim().toUpperCase() ? symbol : parsed.symbol };
}

async function eachSymbol<T>(spread: Spread, read: (symbol: string) => Promise<T>): Promise<Map<string, T>> {
  const results = await Promise.all(spread.symbols.map(read));
  return new Map(spread.symbols.map((s, i) => [s, results[i]]));
}

const candlesOf = (results: Map<string, HistoryResult>) => new Map([...results].map(([s, r]) => [s, r.candles]));

/**
 * The Spread's HistoryResult from its symbols': its bars where all have one; fetched as long
 * ago as the oldest of them was; stale when any is; its window starting where every symbol's
 * window has started; and an empty window when any symbol's is.
 */
export function combineSpreadHistory(spread: Spread, results: Map<string, HistoryResult>): HistoryResult {
  const candles = spreadBars(spread, candlesOf(results));
  const all = [...results.values()];
  const asOfs = all.map((r) => r.asOf).filter((a): a is number => a !== null);
  const out: HistoryResult = {
    candles,
    asOf: asOfs.length === all.length && asOfs.length > 0 ? Math.min(...asOfs) : null,
    stale: all.some((r) => r.stale),
  };
  const starts = all.map((r) => r.windowStart);
  if (starts.length > 0 && starts.every((s): s is number => s !== undefined)) {
    const from = Math.max(...starts);
    // The time of the Spread's first bar in the window, as each symbol's marks its own.
    out.windowStart = candles.find((c) => c.time >= from)?.time ?? from;
  }
  if (all.some((r) => r.emptyWindow)) {
    out.emptyWindow = true;
    // No symbol's window has bars, so neither has the Spread's: only warmup bars before it.
    if (out.windowStart !== undefined) out.candles = candles.filter((c) => c.time < out.windowStart!);
  }
  return out;
}

/** `service`, taking a Spread's expression (#210) wherever it takes a symbol. */
export function withSpreads(service: PriceHistoryService): PriceHistoryService {
  const bars = (spread: Spread, candles: Map<string, Candle[]>) => spreadBars(spread, candles);
  async function getHistoryWithFreshness(...[symbol, window, sessions, warmup]: Parameters<PriceHistoryService["getHistoryWithFreshness"]>) {
    const { spread, plain } = read(symbol);
    if (!spread) return service.getHistoryWithFreshness(plain, window, sessions, warmup);
    return combineSpreadHistory(spread, await eachSymbol(spread, (s) => service.getHistoryWithFreshness(s, window, sessions, warmup)));
  }
  return {
    async getHistory(symbol, window, sessions, warmup) {
      return (await getHistoryWithFreshness(symbol, window, sessions, warmup)).candles;
    },
    getHistoryWithFreshness,
    async getDailyHistory(symbol, from) {
      const { spread, plain } = read(symbol);
      if (!spread) return service.getDailyHistory(plain, from);
      return bars(spread, await eachSymbol(spread, (s) => service.getDailyHistory(s, from)));
    },
    async getFullDailyHistory(symbol, from) {
      const { spread, plain } = read(symbol);
      if (!spread) return service.getFullDailyHistory(plain, from);
      return combineSpreadHistory(spread, await eachSymbol(spread, (s) => service.getFullDailyHistory(s, from)));
    },
    async getBarsBefore(symbol, window, before, count, sessions) {
      const { spread, plain } = read(symbol);
      if (!spread) return service.getBarsBefore(plain, window, before, count, sessions);
      return bars(spread, await eachSymbol(spread, (s) => service.getBarsBefore(s, window, before, count, sessions)));
    },
  };
}
