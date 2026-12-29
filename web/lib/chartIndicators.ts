import type { Candle } from "./api";
import type { ChartIndicator, IndicatorWidth } from "./chartState";
import type { IndicatorInfo, IndicatorOutputInfo, IndicatorResult, IndicatorSpec } from "./indicatorsApi";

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

/** A saved copy whose Indicator is registered and usable now, with what it is. */
export type ShownIndicator = { copy: ChartIndicator; info: IndicatorInfo };

/** The copies the chart can draw now, in their order; one whose Indicator isn't listed (its Plugin
 * is switched off) is left out until it is. */
export function shownIndicators(copies: readonly ChartIndicator[], infos: readonly IndicatorInfo[] | undefined): ShownIndicator[] {
  if (!infos) return [];
  const byKey = new Map(infos.map((i) => [i.key, i]));
  return copies.flatMap((copy) => {
    const info = byKey.get(copy.indicator);
    return info ? [{ copy, info }] : [];
  });
}

/** A copy's parameters: its own, else the Indicator's defaults (for every parameter it declares). */
export function paramsOf({ copy, info }: ShownIndicator): Record<string, number> {
  return Object.fromEntries(info.parameters.map((p) => [p.key, copy.params[p.key] ?? p.default]));
}

/** What to ask the server for, one per shown copy, in order. */
export function indicatorSpecs(shown: readonly ShownIndicator[]): IndicatorSpec[] {
  return shown.map((s) => ({ indicator: s.info.key, params: paramsOf(s) }));
}

/** What to ask the server's lookback for: every saved copy, registered or not (the server skips
 * one it can't use), so the warmup needn't wait for the list of Indicators. */
export function lookbackSpecs(copies: readonly ChartIndicator[]): IndicatorSpec[] {
  return copies.map((c) => ({ indicator: c.indicator, params: c.params }));
}

/** A copy's name in the legend and the dialog: its short name, then its parameters, "SMA 20". */
export function indicatorLabel(shown: ShownIndicator): string {
  const params = paramsOf(shown);
  const values = shown.info.parameters.map((p) => String(params[p.key]));
  return [shown.info.shortName, ...values].join(" ");
}

/** How one output of a copy is drawn: the User's style over the Indicator's own. */
export function outputStyle(copy: ChartIndicator, output: IndicatorOutputInfo): { color: string; negativeColor: string; width: IndicatorWidth } {
  const style = copy.styles[output.key] ?? {};
  const color = style.color ?? output.color;
  return { color, negativeColor: style.negativeColor ?? output.negativeColor ?? color, width: style.width ?? 1 };
}

/** One copy's values by output, each a value by bar time; or why the server has none. */
export type CopyValues = { outputs: Record<string, Map<number, number>> } | { error: string };

/** What the server answered for the copies, by copy id, each value keyed by its bar's time. */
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
    const outputs: Record<string, Map<number, number>> = {};
    for (const [key, values] of Object.entries(result.values)) {
      const byTime = new Map<number, number>();
      values.forEach((v, j) => {
        if (v !== null && j < times.length) byTime.set(times[j], v);
      });
      outputs[key] = byTime;
    }
    out.set(copy.id, { outputs });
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
