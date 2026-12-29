// The core's own Indicators (#162): the eight fixed toggles the chart had before (SMA20, SMA50,
// SMA200, EMA20, VWAP, RSI, BOLL, MACD) as six Indicators with editable parameters, registered
// through the same check as a Plugin's (registry.ts). Their maths is maths.ts, unchanged, so
// their values are what the chart drew before. #163 adds the rest of the built-in set here.
import type { IndicatorDefinition, IndicatorParameter } from "@crimsoncowlabs/el-dorado-plugin-api";
import { alignPoints, defineIndicator, type IndicatorRegistry } from "./registry.js";
import { bollinger, ema, macd, rsi, sma, vwap } from "./maths.js";

/** The longest length the dialog takes for a core Indicator. */
const MAX_LENGTH = 1000;

const length = (def: number, label = "Length"): IndicatorParameter => ({
  key: "length",
  label,
  type: "integer",
  default: def,
  min: 1,
  max: MAX_LENGTH,
});

/** An exponential average leans on every bar before it; four times its length is where the
 * oldest bars' weight is gone (under 0.1%), so that many warm it up. */
const EMA_WARMUP = 4;
/** RSI's Wilder smoothing forgets more slowly than an EMA of the same length. */
const RSI_WARMUP = 10;

export const CORE_INDICATORS: readonly IndicatorDefinition[] = [
  {
    id: "sma",
    name: "Simple Moving Average",
    shortName: "SMA",
    description: "The average close of the last Length bars.",
    placement: "price",
    parameters: [length(20)],
    outputs: [{ key: "sma", label: "SMA", color: "#ffd966" }],
    lookback: (p) => p.length,
    calculate: ({ bars, params }) => ({ sma: alignPoints(bars, sma(bars, params.length)) }),
  },
  {
    id: "ema",
    name: "Exponential Moving Average",
    shortName: "EMA",
    description: "An average of the closes that weighs the latest bars most.",
    placement: "price",
    parameters: [length(20)],
    outputs: [{ key: "ema", label: "EMA", color: "#ff8a65" }],
    lookback: (p) => EMA_WARMUP * p.length,
    calculate: ({ bars, params }) => ({ ema: alignPoints(bars, ema(bars, params.length)) }),
  },
  {
    id: "vwap",
    name: "Volume-Weighted Average Price",
    shortName: "VWAP",
    description: "The average typical price, weighted by volume, from the first bar of the Chart Window.",
    placement: "price",
    parameters: [],
    outputs: [{ key: "vwap", label: "VWAP", color: "#80cbc4" }],
    lookback: () => 0,
    // Anchored to the Chart Window's first bar, as it always was.
    calculate: ({ bars, anchor }) => ({ vwap: alignPoints(bars, vwap(bars.slice(anchor))) }),
  },
  {
    id: "rsi",
    name: "Relative Strength Index",
    shortName: "RSI",
    description: "Momentum from 0 to 100: the size of recent gains against recent losses.",
    placement: "pane",
    parameters: [length(14)],
    outputs: [{ key: "rsi", label: "RSI", color: "#ff9900" }],
    lookback: (p) => RSI_WARMUP * p.length,
    calculate: ({ bars, params }) => ({ rsi: alignPoints(bars, rsi(bars, params.length)) }),
  },
  {
    id: "bb",
    name: "Bollinger Bands",
    shortName: "BB",
    description: "A moving average with bands a number of standard deviations above and below it.",
    placement: "price",
    parameters: [length(20), { key: "mult", label: "Standard deviations", type: "number", default: 2, min: 0.1, max: 10, step: 0.1 }],
    outputs: [
      { key: "upper", label: "Upper", color: "#85530a" },
      { key: "middle", label: "Basis", color: "#ce7d03" },
      { key: "lower", label: "Lower", color: "#85530a" },
    ],
    lookback: (p) => p.length,
    calculate: ({ bars, params }) => {
      const b = bollinger(bars, params.length, params.mult);
      return { upper: alignPoints(bars, b.upper), middle: alignPoints(bars, b.middle), lower: alignPoints(bars, b.lower) };
    },
  },
  {
    id: "macd",
    name: "MACD",
    shortName: "MACD",
    description: "A fast EMA less a slow one, its signal line, and the histogram of the two's difference.",
    placement: "pane",
    parameters: [
      { key: "fast", label: "Fast length", type: "integer", default: 12, min: 1, max: MAX_LENGTH },
      { key: "slow", label: "Slow length", type: "integer", default: 26, min: 1, max: MAX_LENGTH },
      { key: "signal", label: "Signal length", type: "integer", default: 9, min: 1, max: MAX_LENGTH },
    ],
    outputs: [
      { key: "histogram", label: "Histogram", kind: "histogram", color: "#057d38", negativeColor: "#9e2a2a" },
      { key: "macd", label: "MACD", color: "#ff9900" },
      { key: "signal", label: "Signal", color: "#ffffff" },
    ],
    lookback: (p) => EMA_WARMUP * Math.max(p.fast, p.slow) + p.signal,
    calculate: ({ bars, params }) => {
      const m = macd(bars, params.fast, params.slow, params.signal);
      return { macd: alignPoints(bars, m.macd), signal: alignPoints(bars, m.signal), histogram: alignPoints(bars, m.histogram) };
    },
  },
];

/** Registers the core's own Indicators, always available, under their own ids. */
export function registerCoreIndicators(registry: IndicatorRegistry): void {
  for (const definition of CORE_INDICATORS) {
    const checked = defineIndicator(definition);
    registry.register({ key: checked.id, enabled: () => true, definition: checked });
  }
}
