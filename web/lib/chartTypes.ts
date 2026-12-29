import type { UTCTimestamp } from "lightweight-charts";
import type { Candle } from "./api";
import { barSession, DIM_DOWN, DIM_UP, priceBarData } from "./extendedHours";

/**
 * The chart types (#169, ADR-0028): what the price series draws the Price Bars as. Pure, so the
 * chart widget only creates the lightweight-charts series each one is drawn with and sets the
 * data these work out.
 *
 * Every type but Heikin Ashi draws the bars as they are. Heikin Ashi draws bars of its own,
 * worked out from them (heikinAshi()), and only the price series draws those: the volume, the
 * Indicators (calculated on the server over the real bars, as the Price Alerts on them are), the
 * Drawings' magnet, the Price Alert lines, Symbol Comparison and the volume profile all keep to the
 * real bars. The OHLC legend shows the Heikin Ashi bar under the crosshair (what is drawn there),
 * and the price scale's last-price label stays the real last close.
 *
 * Renko, Kagi, point and figure and line break are left out (ADR-0028's amendment): they need bars
 * built from price moves, which the Price Bar store doesn't hold.
 */
export const CHART_TYPES = ["candles", "hollow", "heikinAshi", "bars", "line", "step", "area", "baseline", "highLow", "columns"] as const;
export type ChartType = (typeof CHART_TYPES)[number];

export const CHART_TYPE_LABEL: Record<ChartType, string> = {
  candles: "Candles",
  hollow: "Hollow candles",
  heikinAshi: "Heikin Ashi",
  bars: "Bars",
  line: "Line",
  step: "Step line",
  area: "Area",
  baseline: "Baseline",
  highLow: "High-low",
  columns: "Columns",
};

/** The chart's up and down colours, and a hollow candle's empty body. */
export const UP = "#00c853";
export const DOWN = "#ff3d3d";
export const HOLLOW = "rgba(0,0,0,0)";

/** The types drawn as one value a bar, its close. */
const CLOSE_TYPES: ReadonlySet<ChartType> = new Set(["line", "step", "area", "baseline"]);

/** Whether a chart type draws one value a bar (its close) rather than a bar's shape. */
export function drawsCloses(type: ChartType): boolean {
  return CLOSE_TYPES.has(type);
}

/** The bar after `prev` (the last Heikin Ashi bar, none for the first) as Heikin Ashi, with `bar`'s time and volume. */
export function nextHeikinAshi(prev: Candle | undefined, bar: Candle): Candle {
  const close = (bar.open + bar.high + bar.low + bar.close) / 4;
  const open = prev ? (prev.open + prev.close) / 2 : (bar.open + bar.close) / 2;
  return { ...bar, open, close, high: Math.max(bar.high, open, close), low: Math.min(bar.low, open, close) };
}

/** Heikin Ashi bars for `bars`, oldest first: TradingView's definition (nextHeikinAshi). */
export function heikinAshi(bars: readonly Candle[]): Candle[] {
  const out: Candle[] = [];
  for (const bar of bars) out.push(nextHeikinAshi(out[out.length - 1], bar));
  return out;
}

/** One datum of the price series, whichever type it is: OHLC (candles, bars, Heikin Ashi), a value
 * (line, step line, area, baseline), or the custom series' fields (high-low, columns). */
export type PriceSeriesDatum = {
  time: UTCTimestamp;
  open?: number;
  high?: number;
  low?: number;
  close?: number;
  value?: number;
  color?: string;
  borderColor?: string;
  wickColor?: string;
};

const ts = (t: number) => t as UTCTimestamp;
const isExtended = (dim: boolean, c: Candle) => dim && barSession(c.time) !== "core";
const ohlc = (c: Candle): PriceSeriesDatum => ({ time: ts(c.time), open: c.open, high: c.high, low: c.low, close: c.close });

/**
 * The price series' data for the drawn bars as `type` draws them. With `dimExtended` (EXT on),
 * each bar outside `core` of a bar-shaped type carries a dimmed colour (eodgooch/OpenTerminal#216);
 * line types are drawn at full strength, as before.
 *
 * Hollow candles and columns go up or down by the close against the last bar's close (the first
 * bar's against its own open), as TradingView's do; a hollow candle is empty when it closes
 * above its own open.
 */
export function priceSeriesData(type: ChartType, drawn: readonly Candle[], dimExtended: boolean): PriceSeriesDatum[] {
  if (CLOSE_TYPES.has(type)) return drawn.map((c) => ({ time: ts(c.time), value: c.close }));
  const upOnTheBar = (c: Candle, i: number) => c.close >= (i > 0 ? drawn[i - 1].close : c.open);
  switch (type) {
    case "candles":
    case "bars":
      return priceBarData(drawn, dimExtended);
    case "heikinAshi":
      return heikinAshi(drawn).map((h, i) => candleColours(ohlc(h), h.close >= h.open, isExtended(dimExtended, drawn[i])));
    case "hollow":
      return drawn.map((c, i) => {
        const ext = isExtended(dimExtended, c);
        const ink = upOnTheBar(c, i) ? (ext ? DIM_UP : UP) : ext ? DIM_DOWN : DOWN;
        return { ...ohlc(c), color: c.close > c.open ? HOLLOW : ink, borderColor: ink, wickColor: ink };
      });
    case "highLow":
      return drawn.map((c) => ({
        time: ts(c.time),
        high: c.high,
        low: c.low,
        close: c.close,
        ...(isExtended(dimExtended, c) && { color: c.close >= c.open ? DIM_UP : DIM_DOWN }),
      }));
    case "columns":
      return drawn.map((c, i) => {
        const up = upOnTheBar(c, i);
        const ext = isExtended(dimExtended, c);
        return { time: ts(c.time), close: c.close, color: up ? (ext ? DIM_UP : UP) : ext ? DIM_DOWN : DOWN };
      });
    default:
      return [];
  }
}

/** A candle or OHLC bar left in the series' colours, or dimmed outside `core`. */
function candleColours(datum: PriceSeriesDatum, up: boolean, dim: boolean): PriceSeriesDatum {
  if (!dim) return datum;
  const color = up ? DIM_UP : DIM_DOWN;
  return { ...datum, color, borderColor: color, wickColor: color };
}
