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
 * Volume candles draw the real bars as candles whose width follows each one's volume against the
 * bars in view (volumeCandleWidths()); only the width is the volume's, so everything that keeps to
 * the real bars keeps to them as on candles.
 *
 * Renko, Kagi, point and figure and line break are left out (ADR-0028's amendment): they need bars
 * built from price moves, which the Price Bar store doesn't hold.
 */
export const CHART_TYPES = ["candles", "hollow", "heikinAshi", "bars", "line", "step", "area", "baseline", "highLow", "columns", "volumeCandles"] as const;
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
  volumeCandles: "Volume candles",
};

/** The chart's up and down colours, and a hollow candle's empty body. */
export const UP = "#00c853";
export const DOWN = "#ff3d3d";
export const HOLLOW = "rgba(0,0,0,0)";
/** The line types' colour, and high-low bars', in full and dimmed outside `core`. */
export const LINE_COLOR = "#ff9900";
export const HIGH_LOW = "#4fc3f7";
const DIM_HIGH_LOW = "rgba(79,195,247,0.35)";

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
 * (line, step line, area, baseline), or the custom series' fields (high-low, columns, volume candles). */
export type PriceSeriesDatum = {
  time: UTCTimestamp;
  open?: number;
  high?: number;
  low?: number;
  close?: number;
  value?: number;
  volume?: number;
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
  const upOnTheBar = (c: Candle, i: number) => c.close >= (i > 0 ? drawn[i - 1].close : c.open);
  switch (type) {
    case "line":
    case "step":
    case "area":
    case "baseline":
      return drawn.map((c) => ({ time: ts(c.time), value: c.close }));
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
    case "volumeCandles":
      // Each bar's colours are its own: a custom series has no up and down colours.
      return drawn.map((c) => {
        const ext = isExtended(dimExtended, c);
        const ink = c.close >= c.open ? (ext ? DIM_UP : UP) : ext ? DIM_DOWN : DOWN;
        return { ...ohlc(c), volume: c.volume, color: ink, wickColor: ink };
      });
    case "highLow":
      return drawn.map((c) => ({
        time: ts(c.time),
        high: c.high,
        low: c.low,
        close: c.close,
        ...(isExtended(dimExtended, c) && { color: DIM_HIGH_LOW }),
      }));
    case "columns":
      return drawn.map((c, i) => {
        const up = upOnTheBar(c, i);
        const ext = isExtended(dimExtended, c);
        return { time: ts(c.time), close: c.close, color: up ? (ext ? DIM_UP : UP) : ext ? DIM_DOWN : DOWN };
      });
  }
}

/** A candle or OHLC bar left in the series' colours, or dimmed outside `core`. */
function candleColours(datum: PriceSeriesDatum, up: boolean, dim: boolean): PriceSeriesDatum {
  if (!dim) return datum;
  const color = up ? DIM_UP : DIM_DOWN;
  return { ...datum, color, borderColor: color, wickColor: color };
}

/**
 * A volume candle's width as shares of the bar spacing (#212). lightweight-charts keeps bars evenly
 * spaced, so this isn't a true equivolume chart: each candle stays centred on its bar's place and
 * only its width follows its volume, never more than `maxShare` of the spacing so neighbours never
 * touch, and never less than `minShare` (or a pixel) so a bar of little volume is still seen. When
 * no bar in view has volume, they are all drawn at `standardShare`, about a plain candle's width.
 */
export const VOLUME_CANDLE = { minShare: 0.15, standardShare: 0.6, maxShare: 0.9 } as const;

const hasVolume = (v: number | undefined): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

/**
 * The widths, in pixels, of volume candles of `volumes` (the bars in view, so the widths are worked
 * out again as the view scrolls or zooms) at `barSpacing` pixels apart: in proportion to the most
 * volume among them, which is drawn at `maxShare` of the spacing. A bar with no volume (0, or none
 * given or not a number) is drawn at the minimum, as the least volume there can be, unless no bar
 * among them has volume (a Spread's are all 0): then every bar is drawn at the standard width, as
 * plain candles.
 */
export function volumeCandleWidths(volumes: readonly (number | undefined)[], barSpacing: number): number[] {
  const most = volumes.reduce<number>((m, v) => (hasVolume(v) && v > m ? v : m), 0);
  const max = barSpacing * VOLUME_CANDLE.maxShare;
  const min = barSpacing * VOLUME_CANDLE.minShare;
  return volumes.map((v) => {
    if (most === 0) return Math.max(1, barSpacing * VOLUME_CANDLE.standardShare);
    const width = hasVolume(v) ? Math.max(min, (max * v) / most) : min;
    return Math.max(1, width);
  });
}
