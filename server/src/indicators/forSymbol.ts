// An Indicator calculated by the server for a symbol on its own, with no browser open (#162): the
// Chart Window's Price Bars and the warmup bars before them, read as /history serves them, then
// the same calculation the chart's values come from (registry.ts). What a Price Alert on an
// Indicator (#171) checks.
import type { IndicatorBar } from "@crimsoncowlabs/el-dorado-plugin-api";
import type { HistoryResult, Sessions } from "../priceHistory.js";
import { anchorIndex, type IndicatorRegistry } from "./registry.js";
import { chainCalculator, chainLookback, type IndicatorSourceSpec } from "./chain.js";

/** The Indicator isn't registered, or its Plugin is switched off. */
export class IndicatorUnavailableError extends Error {
  constructor(readonly key: string) {
    super(`There's no Indicator "${key}", or its Plugin is switched off.`);
  }
}

export interface SymbolIndicatorRequest {
  symbol: string;
  /** A Chart Window key as priceHistory takes it ("6M", or "1D@1m" for 1m bars on 1D). */
  window: string;
  sessions?: Sessions;
  /** The registered Indicator's key ("sma", "example:momentum"). */
  indicator: string;
  /** Its parameters; any left out are their defaults. */
  params?: Record<string, unknown>;
  /** Another Indicator's output it is calculated from (#209), when it isn't the price. */
  source?: IndicatorSourceSpec;
}

export interface SymbolIndicatorValues {
  /** The Chart Window's own bars, oldest first. */
  bars: IndicatorBar[];
  /** Each output's values, one per bar of `bars`, then as many past the last as its `ahead` asks (#163). */
  values: Record<string, (number | null)[]>;
}

/** Reads a window's bars with up to `warmup` bars before it, as priceHistory serves /history. */
export type ReadHistory = (symbol: string, window: string, sessions: Sessions, warmup: number) => Promise<HistoryResult>;

export async function calculateForSymbol(
  registry: IndicatorRegistry,
  readHistory: ReadHistory,
  request: SymbolIndicatorRequest
): Promise<SymbolIndicatorValues> {
  if (!registry.get(request.indicator)) throw new IndicatorUnavailableError(request.indicator);
  const spec = { indicator: request.indicator, params: request.params, ...(request.source && { source: request.source }) };
  const warmup = chainLookback(registry, spec);
  const history = await readHistory(request.symbol, request.window, request.sessions ?? "core", warmup);
  const bars: IndicatorBar[] = history.candles.map((c) => ({ ...c, volume: c.volume ?? 0 }));
  const anchor = anchorIndex(bars, history.windowStart);
  const values = await chainCalculator(registry, bars, anchor)(spec);
  return {
    bars: bars.slice(anchor),
    values: Object.fromEntries(Object.entries(values).map(([key, series]) => [key, series.slice(anchor)])),
  };
}
