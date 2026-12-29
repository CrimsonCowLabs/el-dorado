// Price Alerts on Indicators (#171): the price crossing an Indicator's line, two Indicator lines
// crossing (SMA 20 through SMA 50), or an Indicator's value crossing a level (RSI through 70),
// checked by the User's own server with the calculation the chart draws (indicators/registry.ts),
// so they fire with no browser open.
//
// The values are the chart's: the alert's Bar Interval loads the Chart Window the chart's
// interval picker loads (web/lib/chartState.ts's INTERVAL_WINDOW), with as many warmup bars as
// the longest lookback among the alert's Indicators (capped at 200, as the chart's are), the
// same Market Sessions (`all` on an intraday window when the alert watches an extended session,
// as the chart's EXT asks), and the last bar moved by the live quote where the chart moves it
// (web/lib/liveTick.ts). VWAP is anchored to the window's first bar, as on the chart.
//
// A crossing is measured on bars: it fires on the bar where the line is on the other side from
// where it was at the bar before, so it fires on the bar the cross happens in, whenever in that
// bar the check sees it, and the last check's price plays no part. Only the bar the time is in
// now is checked: a cross on bars from before (a day the server was down) never fires late.
//
// An alert on a Plugin's Indicator waits while that Plugin is switched off: it is skipped, says
// so ("paused: the example Plugin is switched off"), and is checked again once the Plugin is on.
import type { IndicatorBar } from "@crimsoncowlabs/el-dorado-plugin-api";
import { marketSession } from "@crimsoncowlabs/el-dorado-market-calendar";
import type { ReadHistory } from "../indicators/forSymbol.js";
import {
  anchorIndex,
  calculateIndicator,
  IndicatorParamsError,
  lookbackOf,
  resolveParams,
  type IndicatorRegistry,
  type RegisteredIndicator,
} from "../indicators/registry.js";
import type { Sessions } from "../priceHistory.js";
import {
  barKey,
  barKeyOfBar,
  conditionMet,
  isDelayed,
  quoteWatched,
  type AlertBarInterval,
  type AlertCheck,
  type AlertFire,
  type AlertQuote,
  type AlertState,
  type IndicatorLineRef,
  type IndicatorTarget,
  type PriceAlertInput,
} from "./alerts.js";

/** The Chart Window each Bar Interval's bars are read from, as the chart's interval picker loads
 * them (INTERVAL_WINDOW), in priceHistory's window keys (windowAt). */
export const INDICATOR_ALERT_WINDOWS: Record<AlertBarInterval, string> = {
  "1m": "1D@1m",
  "5m": "1D",
  "15m": "5D",
  "30m": "5D@30m",
  "1h": "1M",
  "4h": "1M@4h",
  "1D": "1Y",
  "1W": "5Y",
  "1M": "MAX",
};

/** The Chart Windows with extended-hours bars, the chart's EXT_RANGES (web/lib/extendedHours.ts). */
const EXT_WINDOWS = new Set(["1D", "5D", "1M"]);

/** The Bar Intervals whose chart moves its last bar with the live quote (web/lib/liveTick.ts):
 * those of the 1D and 5D windows, and 1m, 30m and 4h on whatever window they load. */
const LIVE_TICK_INTERVALS: ReadonlySet<AlertBarInterval> = new Set(["1m", "5m", "15m", "30m", "4h"]);

/** The sessions the bars are read in: `all` on an intraday window when the alert watches an
 * extended session (the chart with EXT on), else `core`. */
export function alertHistorySessions(alert: Pick<PriceAlertInput, "interval" | "sessions">): Sessions {
  const window = INDICATOR_ALERT_WINDOWS[alert.interval].split("@")[0];
  return EXT_WINDOWS.has(window) && alert.sessions.some((s) => s !== "core") ? "all" : "core";
}

/**
 * The bars with the last moved by the live quote, as the chart moves it: its close to the price,
 * its high and low out to it, only at an interval whose chart ticks live, only in `core` (now and
 * for the bar: quotes carry the regular-market price), and only when the quote's price was made
 * in that bar. Otherwise the bars as they are.
 */
export function withLiveTick(
  bars: readonly IndicatorBar[],
  quote: AlertQuote | null,
  interval: AlertBarInterval,
  now: number,
  allHours: boolean
): IndicatorBar[] {
  const last = bars.at(-1);
  if (!last || !quote || !LIVE_TICK_INTERVALS.has(interval)) return [...bars];
  if (!Number.isFinite(quote.price) || quote.price <= 0) return [...bars];
  if (marketSession(new Date(now)).equity !== "core" || marketSession(new Date(last.time * 1000)).equity !== "core") return [...bars];
  if (barKeyOfBar(interval, last.time, allHours) !== barKey(interval, quote.time ?? now, allHours)) return [...bars];
  const ticked = { ...last, close: quote.price, high: Math.max(last.high, quote.price), low: Math.min(last.low, quote.price) };
  return [...bars.slice(0, -1), ticked];
}

/** The Indicator lines an alert names, `of`'s first. */
export function linesOf(target: IndicatorTarget): IndicatorLineRef[] {
  return [target.of, target.against].filter((l): l is IndicatorLineRef => typeof l === "object");
}

/** The Plugin an Indicator's key names ("example" of "example:momentum"), or none for the core's. */
const pluginOfKey = (key: string): string | undefined => (key.includes(":") ? key.slice(0, key.indexOf(":")) : undefined);

/**
 * Why an alert on an Indicator is waiting rather than checked, or null when it can be checked:
 * its Plugin is switched off, or isn't loaded (or there is no such Indicator now), or it was kept
 * with parameters its Indicator now refuses (#174). It is checked again as soon as the reason
 * goes; nothing is deleted.
 */
export function indicatorAlertPause(registry: IndicatorRegistry, target: IndicatorTarget): string | null {
  for (const line of linesOf(target)) {
    const entry = registry.find(line.indicator);
    if (entry?.enabled()) {
      // Kept before its Indicator refused these parameters (#174): it can't be checked until edited.
      try {
        resolveParams(entry.definition, line.params);
      } catch (err) {
        if (err instanceof IndicatorParamsError) return `paused: ${entry.definition.name}: ${err.message}`;
        throw err;
      }
      continue;
    }
    const plugin = entry?.pluginId ?? pluginOfKey(line.indicator);
    // Named as the Plugins page names it, where it is switched back on (#180).
    if (entry && plugin) return `paused: the ${entry.pluginName ?? plugin} Plugin is switched off`;
    if (plugin) return `paused: the ${plugin} Plugin isn't loaded`;
    return `paused: there's no Indicator "${line.indicator}"`;
  }
  return null;
}

/** A line's name, as the chart's legend names its Indicator ("SMA 20"), with the output's label
 * when the Indicator has more than one ("MACD 12 26 9 Signal"). The key, when it isn't registered. */
export function indicatorLineName(registry: IndicatorRegistry, line: IndicatorLineRef): string {
  const entry = registry.find(line.indicator);
  if (!entry) return line.indicator;
  const { definition } = entry;
  const params = definition.parameters.map((p) => line.params[p.key] ?? p.default);
  const name = [definition.shortName ?? definition.name, ...params].join(" ");
  const output = definition.outputs.find((o) => o.key === line.output);
  return definition.outputs.length > 1 && output ? `${name} ${output.label}` : name;
}

/**
 * An Indicator target as it is kept: each line's Indicator registered (switched on or not, so an
 * alert on a switched-off Plugin's can still be paused and edited), its output one the Indicator
 * has, and its parameters every one resolved (resolveParams), so the alert calculates what was
 * set even if a default changes. An error, saying what is wrong, otherwise.
 */
export function resolveIndicatorTarget(registry: IndicatorRegistry, target: IndicatorTarget): { target: IndicatorTarget } | { error: string } {
  const resolve = (line: IndicatorLineRef): IndicatorLineRef | string => {
    const entry = registry.find(line.indicator);
    if (!entry) return `There's no Indicator "${line.indicator}".`;
    const { definition } = entry;
    if (!definition.outputs.some((o) => o.key === line.output)) {
      return `${definition.name} has no output "${line.output}": it has ${definition.outputs.map((o) => o.key).join(", ")}.`;
    }
    try {
      return { indicator: line.indicator, params: resolveParams(definition, line.params), output: line.output };
    } catch (err) {
      if (err instanceof IndicatorParamsError) return `${definition.name}: ${err.message}.`;
      throw err;
    }
  };
  const of = target.of === "price" ? "price" : resolve(target.of);
  if (typeof of === "string" && of !== "price") return { error: of };
  const against = target.against === "level" ? "level" : resolve(target.against);
  if (typeof against === "string" && against !== "level") return { error: against };
  return { target: { kind: "indicator", of: of as IndicatorLineRef | "price", against: against as IndicatorLineRef | "level" } };
}

/** The bars an alert is checked on and its two sides' values at each: `of` (the price's close
 * where it is the price) and `against` (null for a level, which is the alert's `price`). */
export interface IndicatorAlertSeries {
  bars: IndicatorBar[];
  of: (number | null)[];
  against: (number | null)[] | null;
}

export interface IndicatorAlertDeps {
  registry: IndicatorRegistry;
  /** The bars of a Chart Window with warmup bars, as /history serves the chart's. */
  readHistory: ReadHistory;
}

type SeriesAlert = Pick<PriceAlertInput, "symbol" | "interval" | "sessions"> & { target: IndicatorTarget };

/**
 * A calculator for one round of checks: every alert's bars and values, each history read and
 * each Indicator calculated once per (symbol, Bar Interval, sessions, warmup) and Indicator and
 * parameters, so many alerts on the same lines calculate them once. Make a new one each round.
 * It throws for an alert whose Indicator can't be calculated now (indicatorAlertPause says why
 * when it is switched off) or whose bars can't be read.
 */
export function indicatorAlertCalculator(deps: IndicatorAlertDeps) {
  const bars = new Map<string, Promise<{ bars: IndicatorBar[]; anchor: number }>>();
  const values = new Map<string, Promise<Record<string, (number | null)[]>>>();
  const memoized = <T>(cache: Map<string, Promise<T>>, key: string, make: () => Promise<T>): Promise<T> => {
    let found = cache.get(key);
    if (!found) {
      found = make();
      cache.set(key, found);
    }
    return found;
  };

  return async function seriesOf(alert: SeriesAlert, quote: AlertQuote | null, now: number, allHours: boolean): Promise<IndicatorAlertSeries> {
    const lines = linesOf(alert.target).map((line) => {
      const entry: RegisteredIndicator | undefined = deps.registry.get(line.indicator);
      if (!entry) throw new Error(`There's no Indicator "${line.indicator}", or its Plugin is switched off.`);
      return { line, entry, params: resolveParams(entry.definition, line.params) };
    });
    const warmup = Math.max(0, ...lines.map((l) => lookbackOf(l.entry.definition, l.params)));
    const window = INDICATOR_ALERT_WINDOWS[alert.interval];
    const sessions = alertHistorySessions(alert);
    // The interval too: the live tick it is moved by goes by it.
    const barsKey = `${alert.symbol}|${alert.interval}|${window}|${sessions}|${warmup}`;
    const read = await memoized(bars, barsKey, async () => {
      const history = await deps.readHistory(alert.symbol, window, sessions, warmup);
      const read: IndicatorBar[] = history.candles.map((c) => ({ ...c, volume: c.volume ?? 0 }));
      const ticked = withLiveTick(read, quote, alert.interval, now, allHours);
      return { bars: ticked, anchor: anchorIndex(ticked, history.windowStart) };
    });
    const valuesOf = async ({ line, entry, params }: (typeof lines)[number]) => {
      const key = `${barsKey}|${line.indicator}|${JSON.stringify(params)}`;
      const calculated = await memoized(values, key, () => calculateIndicator(entry.definition, read.bars, params, read.anchor));
      const series = calculated[line.output];
      if (!series) throw new Error(`${entry.definition.name} has no output "${line.output}"`);
      return series.slice(0, read.bars.length);
    };
    const [first, second] = await Promise.all(lines.map(valuesOf));
    if (alert.target.of === "price") return { bars: read.bars, of: read.bars.map((b) => b.close), against: first };
    return { bars: read.bars, of: first, against: alert.target.against === "level" ? null : second };
  };
}

/** Names of an alert's two sides in its message: `subject` the crossing line's (none for the
 * price), `line` the line it crosses (none for a level). */
export interface IndicatorAlertNames {
  subject?: string;
  line?: string;
}

/** The names of an alert's two sides, as its message and the API name them. */
export function indicatorAlertNames(registry: IndicatorRegistry, target: IndicatorTarget): IndicatorAlertNames {
  return {
    ...(target.of !== "price" && { subject: indicatorLineName(registry, target.of) }),
    ...(target.against !== "level" && { line: indicatorLineName(registry, target.against) }),
  };
}

/**
 * Checks one alert on an Indicator against its bars (indicatorAlertCalculator's), with the live
 * quote, at `now` (epoch ms). Skipped, with nothing changed, outside the Market Sessions a stock
 * alert watches, with no quote, or when the last bar isn't the bar the time is in now (the bars
 * have not caught up, or the market hasn't traded in it). Otherwise the condition is met on the
 * last bar's values, a crossing against the bar's before; a once-per-bar alert fires at most
 * once in each bar.
 */
export function checkIndicatorAlert(
  alert: Pick<PriceAlertInput, "condition" | "price" | "firing" | "interval" | "sessions">,
  series: IndicatorAlertSeries,
  quote: AlertQuote | null,
  state: AlertState,
  now: number,
  allHours: boolean,
  names: IndicatorAlertNames
): AlertCheck {
  if (!quote || !Number.isFinite(quote.price)) return { kind: "skip" };
  if (!allHours && !quoteWatched(alert.sessions, quote, now)) return { kind: "skip" };
  const last = series.bars.length - 1;
  if (last < 0) return { kind: "skip" };
  const bar = barKey(alert.interval, quote.time ?? now, allHours);
  if (barKeyOfBar(alert.interval, series.bars[last].time, allHours) !== bar) return { kind: "skip" };
  const levelAt = (i: number) => (series.against ? series.against[i] : alert.price);
  const value = series.of[last];
  const level = levelAt(last);
  if (value === null || level === null) return { kind: "skip" };
  const previous = last > 0 ? series.of[last - 1] : null;
  const previousLevel = last > 0 ? levelAt(last - 1) : null;
  const met = conditionMet(alert.condition, level, previousLevel === null ? null : previous, value, previousLevel ?? level);
  const watched: AlertState = { lastPrice: quote.price, lastFiredBar: state.lastFiredBar };
  if (!met || bar === state.lastFiredBar) return { kind: "watch", state: watched };
  const fire: AlertFire = {
    price: quote.price,
    source: quote.source,
    delayed: isDelayed(quote, now),
    at: now,
    level,
    value,
    barTime: series.bars[last].time,
    ...(names.line !== undefined && { line: names.line }),
    ...(names.subject !== undefined && { subject: names.subject }),
  };
  return { kind: "fire", state: { lastPrice: quote.price, lastFiredBar: bar }, fire };
}
