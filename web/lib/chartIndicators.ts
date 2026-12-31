import type { Candle } from "./api";
import { MAX_CHAIN_LENGTH, type ChartIndicator, type IndicatorWidth } from "./chartState";
import type { IndicatorFillInfo, IndicatorInfo, IndicatorOutputInfo, IndicatorParameterInfo, IndicatorResult, IndicatorSpec } from "./indicatorsApi";
import type { IndicatorLineChoice } from "./priceAlerts";

/**
 * The chart's Indicators (#162): the copies saved in its state, matched with what the server
 * has registered, and the values the server calculated for them. Pure, so ChartWidget's
 * lightweight-charts code only draws what these work out.
 */

/**
 * The most warmup bars (eodgooch/OpenTerminal#224) a chart loads before its first drawn bar, as the
 * server serves at most: the warmup when the server can't say how many its Indicators need.
 */
export const MAX_WARMUP_BARS = 200;

/** A saved copy whose Indicator is registered and usable now, with what it is, and, when it is
 * calculated from another copy's output rather than the price (#209), that copy shown and the
 * output's key. */
export type ShownIndicator = { copy: ChartIndicator; info: IndicatorInfo; source?: { from: ShownIndicator; output: string } };

/** The copies the chart can draw now, in their order; one whose Indicator isn't listed (its Plugin
 * is switched off), or that reads (#209) one that can't be drawn, is left out until it can be. */
export function shownIndicators(copies: readonly ChartIndicator[], infos: readonly IndicatorInfo[] | undefined): ShownIndicator[] {
  if (!infos) return [];
  const byKey = new Map(infos.map((i) => [i.key, i]));
  const byId = new Map(copies.map((c) => [c.id, c]));
  const made = new Map<string, ShownIndicator | null>();
  const show = (copy: ChartIndicator, depth: number): ShownIndicator | null => {
    if (made.has(copy.id)) return made.get(copy.id)!;
    made.set(copy.id, null); // a cycle (never saved: chartState.ts drops one) shows nothing
    const info = byKey.get(copy.indicator);
    let shown: ShownIndicator | null = info ? { copy, info } : null;
    if (shown && copy.source) {
      const sourceCopy = byId.get(copy.source.copy);
      const from = sourceCopy && depth < MAX_CHAIN_LENGTH ? show(sourceCopy, depth + 1) : null;
      shown = from ? { ...shown, source: { from, output: copy.source.output } } : null;
    }
    made.set(copy.id, shown);
    return shown;
  };
  return copies.flatMap((copy) => show(copy, 1) ?? []);
}

/** The pane a copy is drawn in: its own for a pane Indicator; else its source's (#209: an SMA of
 * an RSI is drawn in the RSI's pane, on its scale), or over the price, `price`. */
export function paneOf(shown: ShownIndicator): string {
  if (shown.info.placement === "pane") return shown.copy.id;
  return shown.source ? paneOf(shown.source.from) : "price";
}

/** A copy's parameters: its own, else the Indicator's defaults (for every parameter it declares). */
export function paramsOf({ copy, info }: ShownIndicator): Record<string, number> {
  return Object.fromEntries(info.parameters.map((p) => [p.key, copy.params[p.key] ?? p.default]));
}

/** Why an Indicator can't be calculated with `params`, each within its own bounds: the first
 * parameter not less than the one its `lessThan` names (#174), as the server words it; else null. */
export function paramsProblem(info: IndicatorInfo, params: Readonly<Record<string, number>>): string | null {
  for (const p of info.parameters) {
    const other = p.lessThan === undefined ? undefined : info.parameters.find((o) => o.key === p.lessThan);
    if (other && !(params[p.key] < params[other.key])) return `${p.label} must be less than ${other.label}`;
  }
  return null;
}

/** Why `value` isn't one a parameter can take, as the server words it (resolveParams): a whole
 * number for an `integer`, a finite one otherwise, within its bounds; else null. */
export function paramValueProblem(p: IndicatorParameterInfo, value: number): string | null {
  if (!Number.isFinite(value) || (p.type === "integer" && !Number.isInteger(value))) {
    return `${p.label} must be a ${p.type === "integer" ? "whole" : "finite"} number`;
  }
  if ((p.min !== undefined && value < p.min) || (p.max !== undefined && value > p.max)) {
    const range = p.min !== undefined && p.max !== undefined ? `from ${p.min} to ${p.max}` : p.min !== undefined ? `${p.min} or more` : `${p.max} or less`;
    return `${p.label} must be ${range}`;
  }
  return null;
}

/** Why an Indicator can't be calculated with `params`: the first that isn't a value it can take
 * (paramValueProblem), else the first rule they break together (paramsProblem); else null. A
 * parameter left out is its default, as the server takes it. */
export function resolvedParamsProblem(info: IndicatorInfo, params: Readonly<Record<string, number>>): string | null {
  const full = Object.fromEntries(info.parameters.map((p) => [p.key, params[p.key] ?? p.default]));
  for (const p of info.parameters) {
    const problem = paramValueProblem(p, full[p.key]);
    if (problem) return problem;
  }
  return paramsProblem(info, full);
}

/** What to ask the server for to calculate one shown copy: its Indicator and parameters, and the
 * chain of copies it reads (#209), each nested as its `source`, so the server calculates it in order. */
export function indicatorSpec(shown: ShownIndicator): IndicatorSpec {
  const spec: IndicatorSpec = { indicator: shown.info.key, params: paramsOf(shown) };
  if (shown.source) spec.source = { ...indicatorSpec(shown.source.from), output: shown.source.output };
  return spec;
}

/** What to ask the server for, one per shown copy, in order. */
export function indicatorSpecs(shown: readonly ShownIndicator[]): IndicatorSpec[] {
  return shown.map(indicatorSpec);
}

/** What to ask the server's lookback for: every saved copy, registered or not (the server skips
 * one it can't use), so the warmup needn't wait for the list of Indicators; each with the chain
 * it reads (#209), whose lookbacks the server adds up. */
export function lookbackSpecs(copies: readonly ChartIndicator[]): IndicatorSpec[] {
  const byId = new Map(copies.map((c) => [c.id, c]));
  const specOf = (copy: ChartIndicator, depth: number): IndicatorSpec => {
    const spec: IndicatorSpec = { indicator: copy.indicator, params: copy.params };
    const from = copy.source && byId.get(copy.source.copy);
    if (from && depth < MAX_CHAIN_LENGTH) spec.source = { ...specOf(from, depth + 1), output: copy.source!.output };
    return spec;
  };
  return copies.map((c) => specOf(c, 1));
}

/** A copy's name in the legend and the dialog: its short name, then its parameters, "SMA 20";
 * and what it reads (#209) in brackets, "SMA 9 (RSI 14)", as the server names an alert's line. */
export function indicatorLabel(shown: ShownIndicator): string {
  const params = paramsOf(shown);
  const values = shown.info.parameters.map((p) => String(params[p.key]));
  const name = [shown.info.shortName, ...values].join(" ");
  return shown.source ? `${name} (${outputLabel(shown.source.from, shown.source.output)})` : name;
}

/** One output of a copy, as the legend names the copy, with the output's label when it has more
 * than one ("MACD 12 26 9 Signal"). */
export function outputLabel(shown: ShownIndicator, output: string): string {
  const label = indicatorLabel(shown);
  const o = shown.info.outputs.find((x) => x.key === output);
  return shown.info.outputs.length > 1 && o ? `${label} ${o.label}` : label;
}

/** How one output of a copy is drawn: the User's style over the Indicator's own. */
export function outputStyle(copy: ChartIndicator, output: IndicatorOutputInfo): { color: string; negativeColor: string; width: IndicatorWidth } {
  const style = copy.styles[output.key] ?? {};
  const color = style.color ?? output.color;
  return { color, negativeColor: style.negativeColor ?? output.negativeColor ?? color, width: style.width ?? 1 };
}

/** How one fill of a copy is shaded (#163): the User's colours over the Indicator's own, one
 * colour on both sides of a crossing when it has no `negativeColor`. */
export function fillStyle(copy: ChartIndicator, fill: IndicatorFillInfo): { color: string; negativeColor: string } {
  const style = copy.styles[fill.key] ?? {};
  const color = style.color ?? fill.color;
  return { color, negativeColor: style.negativeColor ?? fill.negativeColor ?? color };
}

const DAY = 86_400;

/**
 * The times of `count` bars after the last of `times` (#163), for values an Indicator draws past
 * the last bar: a Bar Interval apart, the smallest step between the last bars, so a night's or a
 * weekend's gap doesn't widen it. Daily bars that skip Saturdays and Sundays skip them here too.
 */
export function aheadTimes(times: readonly number[], count: number): number[] {
  if (times.length < 2 || count <= 0) return [];
  let step = Infinity;
  for (let i = Math.max(1, times.length - 10); i < times.length; i++) {
    const gap = times[i] - times[i - 1];
    if (gap > 0) step = Math.min(step, gap);
  }
  if (!Number.isFinite(step)) return [];
  // Weekends are skipped for daily bars that skip them (a stock's), not for those that don't (crypto's).
  const weekend = (t: number) => [0, 6].includes(new Date(t * 1000).getUTCDay());
  const daily = step >= DAY && step < 7 * DAY && !times.slice(-10).some(weekend);
  const out: number[] = [];
  let t = times[times.length - 1];
  while (out.length < count) {
    t += step;
    if (daily && weekend(t)) continue;
    out.push(t);
  }
  return out;
}

/** One copy's values by output, each a value by bar time, and the times past the last bar it
 * has values at (#163); or why the server has none. */
export type CopyValues = { outputs: Record<string, Map<number, number>>; ahead: number[] } | { error: string };

/** The most bars any copy draws past the last bar (#177): what a view ending at it leaves room for. */
export function mostBarsAhead(values: ReadonlyMap<string, CopyValues> | null | undefined): number {
  let most = 0;
  for (const v of values?.values() ?? []) if ("ahead" in v) most = Math.max(most, v.ahead.length);
  return most;
}

/** What the server answered for the copies, by copy id, each value keyed by its bar's time, and
 * any past the last bar by the times ahead of it. */
export function valuesByCopy(
  shown: readonly ShownIndicator[],
  times: readonly number[],
  results: readonly IndicatorResult[]
): Map<string, CopyValues> {
  const out = new Map<string, CopyValues>();
  shown.forEach(({ copy }, i) => {
    const result = results[i];
    if (!result) return;
    if ("error" in result) {
      out.set(copy.id, { error: result.error });
      return;
    }
    const past = Math.max(0, ...Object.values(result.values).map((v) => v.length - times.length));
    const ahead = aheadTimes(times, past);
    const all = [...times, ...ahead];
    const outputs: Record<string, Map<number, number>> = {};
    for (const [key, values] of Object.entries(result.values)) {
      const byTime = new Map<number, number>();
      values.forEach((v, j) => {
        if (v !== null && j < all.length) byTime.set(all[j], v);
      });
      outputs[key] = byTime;
    }
    out.set(copy.id, { outputs, ahead });
  });
  return out;
}

/**
 * The bars to calculate over: the hidden warmup bars and the drawn ones, with the drawn last bar
 * replaced by `live` when it is that bar as the live quote has moved it, so the Indicators tick
 * with the price.
 */
export function calculationBars(hidden: readonly Candle[], drawn: readonly Candle[], live: Candle | null): Candle[] {
  const all = hidden.length > 0 ? [...hidden, ...drawn] : [...drawn];
  const last = all[all.length - 1];
  if (live && last && live.time === last.time && live !== last) all[all.length - 1] = live;
  return all;
}

/**
 * The least time between a chart's calculations that only carry its bars on (#173): a live
 * tick's, a replay step's. Each is a full calculation over every bar, so the values drawn are
 * exactly the server's; the chart just asks for them at most this often, and never while the
 * last is unanswered, however many bars are loaded or however fast a replay plays.
 */
export const CALCULATION_INTERVAL_MS = 500;

const sameBar = (a: Candle, b: Candle) =>
  a === b || (a.time === b.time && a.open === b.open && a.high === b.high && a.low === b.low && a.close === b.close && a.volume === b.volume);

/**
 * Whether `next` is `prev` carried on: the same bars, but for its last one moved (a live tick)
 * and any after it (a new bar, a replay step).
 */
function carriesOn(prev: readonly Candle[], next: readonly Candle[]): boolean {
  if (prev.length === 0 || next.length < prev.length) return false;
  for (let i = 0; i < prev.length - 1; i++) if (!sameBar(prev[i], next[i])) return false;
  return prev[prev.length - 1].time === next[prev.length - 1].time;
}

/**
 * How long to wait before sending the calculation `wanted`, after `sent` was sent at `sent.at`
 * (ms): 0 to send it now, null until the one sent is answered. `key` is what's calculated apart
 * from the bars (the symbol, the Indicators, the anchor). Only bars carried on wait: anything
 * else (other Indicators, older bars loaded, a replay started) is sent at once.
 */
export function calculationWait(
  sent: { key: string; bars: readonly Candle[]; at: number } | null,
  wanted: { key: string; bars: readonly Candle[] },
  now: number,
  busy: boolean
): number | null {
  if (!sent || sent.key !== wanted.key || !carriesOn(sent.bars, wanted.bars)) return 0;
  if (sent.bars.length === wanted.bars.length && sameBar(sent.bars[sent.bars.length - 1], wanted.bars[wanted.bars.length - 1])) return 0;
  if (busy) return null;
  return Math.max(0, sent.at + CALCULATION_INTERVAL_MS - now);
}

/** A short fingerprint of bars, so the same bars aren't calculated twice and changed ones always are. */
export function barsFingerprint(bars: readonly Candle[]): string {
  let hash = 2166136261;
  const mix = (n: number) => {
    // FNV-1a over each number's text: cheap, and stable across the bars' round trips.
    const s = String(n);
    for (let i = 0; i < s.length; i++) hash = Math.imul(hash ^ s.charCodeAt(i), 16777619);
  };
  for (const b of bars) {
    mix(b.time);
    mix(b.open);
    mix(b.high);
    mix(b.low);
    mix(b.close);
    mix(b.volume);
  }
  return `${bars.length}:${(hash >>> 0).toString(36)}`;
}

/**
 * The lines of the chart's Indicators a Price Alert can be on (#171): each shown copy's outputs,
 * in order, named as the legend names the copy (with the output's label when it has more than
 * one), with its value at the bar `lastTime` (the last bar), or null where it has none there.
 */
export function indicatorLineChoices(
  shown: readonly ShownIndicator[],
  values: ReadonlyMap<string, CopyValues> | null,
  lastTime: number | null
): IndicatorLineChoice[] {
  return shown.flatMap((s) => {
    const spec = indicatorSpec(s);
    const copyValues = values?.get(s.copy.id);
    return s.info.outputs.map((o) => {
      const last = copyValues && "outputs" in copyValues && lastTime !== null ? (copyValues.outputs[o.key]?.get(lastTime) ?? null) : null;
      return {
        key: `${s.copy.id}:${o.key}`,
        copyId: s.copy.id,
        // With the chain it reads (#209), so the server calculates the line the chart draws.
        ref: { ...spec, output: o.key },
        label: outputLabel(s, o.key),
        last,
      };
    });
  });
}
