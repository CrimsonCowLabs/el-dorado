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
// now is checked: a cross on bars from before (a day the server was down) never fires late. The
// check itself is alerts.ts's checkIndicatorCondition, on conditions.ts's seriesConditionAt.
//
// An alert on a Plugin's Indicator waits while that Plugin is switched off: it is skipped, says
// so ("paused: the example Plugin is switched off"), and is checked again once the Plugin is on.
//
// A line on an Indicator calculated from another's output (#209, an SMA of an RSI) keeps that
// chain in its `source`, and is calculated as the chart calculates it (indicators/chain.ts): its
// warmup the chain's lookbacks added up, and it waits while any Indicator along it can't be used.
import type { IndicatorBar } from "@crimsoncowlabs/el-dorado-plugin-api";
import { marketSession } from "@crimsoncowlabs/el-dorado-market-calendar";
import type { ReadHistory } from "../indicators/forSymbol.js";
import { anchorIndex, IndicatorParamsError, indicatorUnavailable, resolveParams, type IndicatorRegistry } from "../indicators/registry.js";
import { chainCalculator, chainLineName, chainLookback, chainOf, MAX_CHAIN_LENGTH } from "../indicators/chain.js";
import { windowAt, type Sessions } from "../priceHistory.js";
import { intervalWindow, isIntradayInterval, parseBarInterval, type BUILT_IN_BAR_INTERVALS } from "../barIntervals.js";
import { barKey, barKeyOfBar, type AlertBarInterval, type AlertQuote, type IndicatorLineRef, type IndicatorTarget, type PriceAlertInput } from "./alerts.js";
import type { Condition } from "./conditions.js";

/** The Chart Window each Bar Interval's bars are read from, as the chart's interval picker loads
 * them (INTERVAL_WINDOW), in priceHistory's window keys (windowAt). */
export const INDICATOR_ALERT_WINDOWS: Record<(typeof BUILT_IN_BAR_INTERVALS)[number], string> = {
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

/** The window key an alert's Bar Interval reads its bars from: a built-in one's above, a custom
 * one's (#207) on the window it loads, as the chart's picker loads it (`1M@2h`, `1Y@2D`). */
export function alertWindow(interval: AlertBarInterval): string {
  if (Object.hasOwn(INDICATOR_ALERT_WINDOWS, interval)) return INDICATOR_ALERT_WINDOWS[interval as keyof typeof INDICATOR_ALERT_WINDOWS];
  const spec = parseBarInterval(interval);
  const window = spec ? windowAt(intervalWindow(spec), spec.name) : null;
  if (window === null) throw new Error(`not a Bar Interval: ${interval}`);
  return window;
}

/** The Chart Windows with extended-hours bars, the chart's EXT_RANGES (web/lib/extendedHours.ts). */
const EXT_WINDOWS = new Set(["1D", "5D", "1M"]);

/** The Bar Intervals whose chart moves its last bar with the live quote (web/lib/liveTick.ts):
 * those of the 1D and 5D windows, 1m, 30m and 4h on whatever window they load, and every custom
 * minutes or hours one (#207). */
const LIVE_TICK_INTERVALS: ReadonlySet<AlertBarInterval> = new Set(["1m", "5m", "15m", "30m", "4h"]);

function ticksLive(interval: AlertBarInterval): boolean {
  if (LIVE_TICK_INTERVALS.has(interval)) return true;
  const spec = parseBarInterval(interval);
  return spec !== null && !spec.builtIn && isIntradayInterval(spec);
}

/** The sessions the bars are read in: `all` on an intraday window when the alert watches an
 * extended session (the chart with EXT on), else `core`. */
export function alertHistorySessions(alert: Pick<PriceAlertInput, "interval" | "sessions">): Sessions {
  const window = alertWindow(alert.interval).split("@")[0];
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
  if (!last || !quote || !ticksLive(interval)) return [...bars];
  // A Spread's price (#211) may be 0 or less, as its bars' may.
  if (!Number.isFinite(quote.price) || (quote.parts === undefined && quote.price <= 0)) return [...bars];
  if (marketSession(new Date(now)).equity !== "core" || marketSession(new Date(last.time * 1000)).equity !== "core") return [...bars];
  if (barKeyOfBar(interval, last.time, allHours) !== barKey(interval, quote.time ?? now, allHours)) return [...bars];
  const ticked = { ...last, close: quote.price, high: Math.max(last.high, quote.price), low: Math.min(last.low, quote.price) };
  return [...bars.slice(0, -1), ticked];
}

/** The Indicator lines an alert names, `of`'s first. */
export function linesOf(target: IndicatorTarget): IndicatorLineRef[] {
  return [target.of, target.against].filter((l): l is IndicatorLineRef => typeof l === "object");
}

/**
 * Why an alert on an Indicator is waiting rather than checked, or null when it can be checked:
 * its Plugin is switched off, or isn't loaded (or there is no such Indicator now), or it was kept
 * with parameters its Indicator now refuses (#174). It is checked again as soon as the reason
 * goes; nothing is deleted.
 */
export function indicatorAlertPause(registry: IndicatorRegistry, target: IndicatorTarget): string | null {
  // Along each line's chain too (#209): its sources wait as it does.
  for (const line of linesOf(target).flatMap((l) => chainOf(l) as IndicatorLineRef[])) {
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
    return `paused: ${indicatorUnavailable(registry, line.indicator)}`;
  }
  return null;
}

/** A line's name, as the chart's legend names its Indicator ("SMA 20"), with the output's label
 * when the Indicator has more than one ("MACD 12 26 9 Signal"), and its source's in brackets
 * (#209, "SMA 9 (RSI 14)"). The key, when it isn't registered. */
export function indicatorLineName(registry: IndicatorRegistry, line: IndicatorLineRef): string {
  return chainLineName(registry, line);
}

/**
 * An Indicator target as it is kept: each line's Indicator registered (switched on or not, so an
 * alert on a switched-off Plugin's can still be paused and edited), its output one the Indicator
 * has, and its parameters every one resolved (resolveParams), so the alert calculates what was
 * set even if a default changes. An error, saying what is wrong, otherwise.
 */
export function resolveIndicatorTarget(registry: IndicatorRegistry, target: IndicatorTarget): { target: IndicatorTarget } | { error: string } {
  const resolve = (line: IndicatorLineRef, depth = 1): IndicatorLineRef | string => {
    const entry = registry.find(line.indicator);
    if (!entry) return `There's no Indicator "${line.indicator}".`;
    const { definition } = entry;
    if (!definition.outputs.some((o) => o.key === line.output)) {
      return `${definition.name} has no output "${line.output}": it has ${definition.outputs.map((o) => o.key).join(", ")}.`;
    }
    let params: Record<string, number>;
    try {
      params = resolveParams(definition, line.params);
    } catch (err) {
      if (err instanceof IndicatorParamsError) return `${definition.name}: ${err.message}.`;
      throw err;
    }
    if (!line.source) return { indicator: line.indicator, params, output: line.output };
    // Its source's chain (#209), resolved the same way.
    if (depth >= MAX_CHAIN_LENGTH) return `${definition.name}'s sources go at most ${MAX_CHAIN_LENGTH - 1} deep.`;
    const source = resolve(line.source, depth + 1);
    if (typeof source === "string") return source;
    return { indicator: line.indicator, params, output: line.output, source };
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

type SeriesAlert = Pick<PriceAlertInput, "interval" | "sessions"> & { symbol: string; target: IndicatorTarget };

/**
 * A calculator for one round of checks: every alert's bars and values, each history read and
 * each Indicator calculated once per (symbol, Bar Interval, sessions, warmup) and Indicator and
 * parameters, so many alerts on the same lines calculate them once. Make a new one each round.
 * It throws for an alert whose Indicator can't be calculated now (indicatorAlertPause says why
 * when it is switched off) or whose bars can't be read.
 */
export function indicatorAlertCalculator(deps: IndicatorAlertDeps) {
  const bars = new Map<string, Promise<{ bars: IndicatorBar[]; anchor: number; calculate: ReturnType<typeof chainCalculator> }>>();
  const memoized = <T>(cache: Map<string, Promise<T>>, key: string, make: () => Promise<T>): Promise<T> => {
    let found = cache.get(key);
    if (!found) {
      found = make();
      cache.set(key, found);
    }
    return found;
  };

  return async function seriesOf(alert: SeriesAlert, quote: AlertQuote | null, now: number, allHours: boolean): Promise<IndicatorAlertSeries> {
    const lines = linesOf(alert.target);
    for (const line of lines.flatMap((l) => chainOf(l))) {
      if (!deps.registry.get(line.indicator)) throw new Error(`There's no Indicator "${line.indicator}", or its Plugin is switched off.`);
    }
    // A chain's lookbacks added up (#209).
    const warmup = Math.max(0, ...lines.map((l) => chainLookback(deps.registry, l)));
    const window = alertWindow(alert.interval);
    const sessions = alertHistorySessions(alert);
    // The interval too: the live tick it is moved by goes by it.
    const barsKey = `${alert.symbol}|${alert.interval}|${window}|${sessions}|${warmup}`;
    const read = await memoized(bars, barsKey, async () => {
      const history = await deps.readHistory(alert.symbol, window, sessions, warmup);
      const read: IndicatorBar[] = history.candles.map((c) => ({ ...c, volume: c.volume ?? 0 }));
      const ticked = withLiveTick(read, quote, alert.interval, now, allHours);
      const anchor = anchorIndex(ticked, history.windowStart);
      // Each chain calculated once over these bars, and each Indicator along it (chain.ts).
      return { bars: ticked, anchor, calculate: chainCalculator(deps.registry, ticked, anchor) };
    });
    const valuesOf = async (line: IndicatorLineRef) => {
      const calculated = await read.calculate(line);
      const series = calculated[line.output];
      if (!series) throw new Error(`${deps.registry.get(line.indicator)?.definition.name ?? line.indicator} has no output "${line.output}"`);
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

/** A condition on an Indicator as it is kept: its target resolved (resolveIndicatorTarget), its
 * `price` the level for one against a level, else 0. An error, saying what is wrong, otherwise.
 * What a Price Alert's (#171) and a screen's (#202) conditions are kept as. */
export function resolveIndicatorCondition(
  registry: IndicatorRegistry,
  condition: Condition & { target: IndicatorTarget }
): { condition: Condition } | { error: string } {
  const resolved = resolveIndicatorTarget(registry, condition.target);
  if ("error" in resolved) return resolved;
  return { condition: { ...condition, target: resolved.target, price: resolved.target.against === "level" ? condition.price : 0 } };
}

/** What the API answers about a condition on an Indicator: its lines' names (`of` null for the
 * price, `against` null for a level) and why it waits (indicatorAlertPause), else null. */
export function indicatorConditionInfo(registry: IndicatorRegistry, target: IndicatorTarget): { of: string | null; against: string | null; paused: string | null } {
  const names = indicatorAlertNames(registry, target);
  return { of: names.subject ?? null, against: names.line ?? null, paused: indicatorAlertPause(registry, target) };
}
