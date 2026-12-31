// Indicators on Indicators (#209): an Indicator calculated from another Indicator's output
// instead of from the price, an SMA of an RSI, an RSI of an OBV. Both the chart and a Price Alert
// name such a chain the same way, each Indicator with what it reads nested in it, so the server
// calculates the same chain, in order, for both:
//
//   { indicator: "sma", params: { length: 9 }, source: { indicator: "rsi", params: { length: 14 }, output: "rsi" } }
//
// The rules:
// - A chain is at most MAX_CHAIN_LENGTH Indicators long, its own included. Written nested, it
//   can't be a cycle; the chart refuses a source that would make one (web/lib/chartState.ts).
// - Its source is calculated first, over the bars, then the Indicator over the source's values,
//   each one a bar whose open, high, low and close are all that value (and whose volume is the
//   bar's own), so an Indicator that reads the close (most do) reads the source's values.
// - A bar where the source has no value (before it is warmed up, or a gap in it, as Supertrend's
//   trends have) is left out of the calculation, and the Indicator has no value there either.
//   Values a source draws past the last bar (`ahead`) aren't read.
// - Its warmup is the lookbacks along the chain added up (an SMA 9 of an RSI 14 needs 9 bars
//   more than the RSI), up to the MAX_LOOKBACK_BARS the chart is served.
// - When any Indicator along the chain can't be calculated now (its Plugin switched off, say,
//   indicatorUnavailable), neither can the chain: the chart doesn't draw it (its dialog says its
//   source isn't available) until it can, an alert waits, and the API answers it as an error.
import type { IndicatorBar } from "@crimsoncowlabs/el-dorado-plugin-api";
import {
  aheadOf,
  calculateIndicator,
  indicatorUnavailable,
  IndicatorParamsError,
  lookbackOf,
  MAX_LOOKBACK_BARS,
  resolveParams,
  type IndicatorRegistry,
  type RegisteredIndicator,
} from "./registry.js";

/** The most Indicators in one chain, the Indicator itself included: an SMA of an RSI is 2. */
export const MAX_CHAIN_LENGTH = 5;

/** One Indicator to calculate, with its parameters (any left out are their defaults), and the
 * other Indicator's output it is calculated from, when it isn't the price. */
export interface IndicatorChainSpec {
  indicator: string;
  params?: unknown;
  source?: IndicatorSourceSpec;
}

/** What an Indicator is calculated from: another Indicator's output, by its output's key. */
export interface IndicatorSourceSpec extends IndicatorChainSpec {
  output: string;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The Indicators along a chain, the spec's own first and its furthest source last. */
export function chainOf(spec: IndicatorChainSpec): IndicatorChainSpec[] {
  const out: IndicatorChainSpec[] = [];
  for (let at: IndicatorChainSpec | undefined = spec; at; at = at.source) out.push(at);
  return out;
}

/**
 * Why a chain isn't one by its shape alone, or null: each source an object naming an Indicator
 * and an output, at most MAX_CHAIN_LENGTH Indicators in all. Whether they are registered is
 * checked when it is calculated.
 */
export function chainShapeProblem(raw: unknown): string | null {
  let length = 1;
  for (let at: unknown = isObject(raw) ? raw.source : undefined; at !== undefined; at = (at as Record<string, unknown>).source) {
    if (!isObject(at) || typeof at.indicator !== "string" || typeof at.output !== "string") {
      return "An Indicator's source is another Indicator's output: { indicator, params, output }.";
    }
    if (++length > MAX_CHAIN_LENGTH) return `An Indicator's sources go at most ${MAX_CHAIN_LENGTH - 1} deep.`;
  }
  return null;
}

/** Why a chain can't be calculated now, or null when it can: the first of its Indicators that
 * can't be (indicatorUnavailable's reason). */
export function chainUnavailable(registry: IndicatorRegistry, spec: IndicatorChainSpec): string | null {
  for (const link of chainOf(spec)) {
    const why = indicatorUnavailable(registry, link.indicator);
    if (why) return why;
  }
  return null;
}

/** An Indicator of a chain that can be calculated now, its parameters resolved, or a throw:
 * an IndicatorParamsError for a parameter it can't take, else saying why it can't be. */
function resolveLink(registry: IndicatorRegistry, link: IndicatorChainSpec): { entry: RegisteredIndicator; params: Record<string, number> } {
  const entry = registry.get(link.indicator);
  if (!entry) throw new Error(indicatorUnavailable(registry, link.indicator) ?? `there's no Indicator "${link.indicator}"`);
  return { entry, params: resolveParams(entry.definition, link.params) };
}

/**
 * How many warmup bars a chain needs: its Indicators' lookbacks added up, up to
 * MAX_LOOKBACK_BARS. Throws as resolveLink does for one that can't be calculated.
 */
export function chainLookback(registry: IndicatorRegistry, spec: IndicatorChainSpec): number {
  let bars = 0;
  for (const link of chainOf(spec)) {
    const { entry, params } = resolveLink(registry, link);
    bars += lookbackOf(entry.definition, params);
  }
  return Math.min(MAX_LOOKBACK_BARS, bars);
}

/** A chain's name as the chart's legend names it: "SMA 9 (RSI 14)", a source with more than one
 * output named with its output's label ("SMA 9 (MACD 12 26 9 Signal)"). An Indicator that isn't
 * registered is named by its key. */
export function chainName(registry: IndicatorRegistry, spec: IndicatorChainSpec): string {
  const entry = registry.find(spec.indicator);
  let name = spec.indicator;
  if (entry) {
    const { definition } = entry;
    const given = isObject(spec.params) ? spec.params : {};
    name = [definition.shortName ?? definition.name, ...definition.parameters.map((p) => given[p.key] ?? p.default)].join(" ");
  }
  return spec.source ? `${name} (${chainLineName(registry, spec.source)})` : name;
}

/** One output of a chain, named as chainName names its chain, with the output's label when its
 * Indicator has more than one ("MACD 12 26 9 Signal"). */
export function chainLineName(registry: IndicatorRegistry, line: IndicatorSourceSpec): string {
  const name = chainName(registry, line);
  const outputs = registry.find(line.indicator)?.definition.outputs ?? [];
  const output = outputs.find((o) => o.key === line.output);
  return outputs.length > 1 && output ? `${name} ${output.label}` : name;
}

/** What a calculator remembers a chain's values by: its Indicators, resolved parameters and outputs read. */
function chainKey(spec: IndicatorChainSpec, params: Record<string, number>, sourceKey: string | null): string {
  const sorted = Object.keys(params).sort().map((k) => [k, params[k]]);
  return JSON.stringify([spec.indicator, sorted, sourceKey]);
}

/**
 * A calculator of chains over one set of bars (oldest first) and anchor: each chain's Indicators
 * in order, each calculated once however many chains read it (the chart's RSI and the SMA of it).
 * A chain that can't be calculated throws, saying why; one whose source can't, saying which.
 */
export function chainCalculator(registry: IndicatorRegistry, bars: readonly IndicatorBar[], anchor: number) {
  const memo = new Map<string, Promise<Record<string, (number | null)[]>>>();

  const calculate = (spec: IndicatorChainSpec, depth: number): { key: string; values: Promise<Record<string, (number | null)[]>> } => {
    if (depth > MAX_CHAIN_LENGTH) throw new Error(`its sources go more than ${MAX_CHAIN_LENGTH - 1} deep`);
    const { entry, params } = resolveLink(registry, spec);
    let source: { key: string; values: Promise<Record<string, (number | null)[]>> } | null = null;
    if (spec.source) {
      try {
        source = calculate(spec.source, depth + 1);
      } catch (err) {
        throw sourceError(registry, spec.source, err);
      }
    }
    const sourceKey = source && spec.source ? `${source.key}>${spec.source.output}` : null;
    const key = chainKey(spec, params, sourceKey);
    let values = memo.get(key);
    if (!values) {
      values = source && spec.source
        ? calculateOverSource(entry, params, spec.source, source.values)
        : calculateIndicator(entry.definition, bars, params, anchor);
      memo.set(key, values);
    }
    return { key, values };
  };

  const calculateOverSource = async (
    entry: RegisteredIndicator,
    params: Record<string, number>,
    line: IndicatorSourceSpec,
    sourceValues: Promise<Record<string, (number | null)[]>>
  ): Promise<Record<string, (number | null)[]>> => {
    let read: Record<string, (number | null)[]>;
    try {
      read = await sourceValues;
    } catch (err) {
      throw sourceError(registry, line, err);
    }
    const series = read[line.output];
    if (!series) throw new Error(`its source ${chainName(registry, line)} has no output "${line.output}"`);
    // The bars the source has a value at, each made of that value.
    const kept: number[] = [];
    const sourceBars: IndicatorBar[] = [];
    bars.forEach((bar, i) => {
      const value = series[i];
      if (value === null || value === undefined) return;
      kept.push(i);
      sourceBars.push({ time: bar.time, open: value, high: value, low: value, close: value, volume: bar.volume });
    });
    const ahead = aheadOf(entry.definition, params);
    const empty = (): (number | null)[] => new Array<number | null>(bars.length + ahead).fill(null);
    if (sourceBars.length === 0) return Object.fromEntries(entry.definition.outputs.map((o) => [o.key, empty()]));
    const keptAnchor = kept.filter((i) => i < anchor).length;
    const calculated = await calculateIndicator(entry.definition, sourceBars, params, keptAnchor);
    const out: Record<string, (number | null)[]> = {};
    for (const [key, values] of Object.entries(calculated)) {
      const spread = empty();
      kept.forEach((barIndex, j) => {
        spread[barIndex] = values[j];
      });
      // Its values past the last bar follow the last bar's.
      for (let k = 0; k < ahead; k++) spread[bars.length + k] = values[sourceBars.length + k];
      out[key] = spread;
    }
    return out;
  };

  /** A chain's values: each of its own Indicator's outputs, one per bar and as many past the last as its `ahead` asks. */
  return (spec: IndicatorChainSpec): Promise<Record<string, (number | null)[]>> => {
    try {
      return calculate(spec, 1).values;
    } catch (err) {
      return Promise.reject(err);
    }
  };
}

/** A source's failure, as the Indicator reading it says it: "its source RSI 14 can't be calculated: …". */
function sourceError(registry: IndicatorRegistry, line: IndicatorSourceSpec, err: unknown): Error {
  const message = err instanceof Error ? err.message : String(err);
  if (message.startsWith("its source ")) return err instanceof Error ? err : new Error(message);
  const wrapped = `its source ${chainName(registry, line)} can't be calculated: ${message}`;
  return err instanceof IndicatorParamsError ? new IndicatorParamsError(wrapped) : new Error(wrapped);
}
