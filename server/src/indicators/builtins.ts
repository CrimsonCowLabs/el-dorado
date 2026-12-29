// The core's own Indicators (#162): the eight fixed toggles the chart had before #162 (SMA20, SMA50,
// SMA200, EMA20, VWAP, RSI, BOLL, MACD) as six Indicators with editable parameters, registered
// through the same check as a Plugin's (registry.ts). Their maths is maths.ts, unchanged, so
// their values are what the chart drew before. #163 adds the rest of the built-in set, with
// TradingView's default parameters and its built-ins' conventions (series.ts).
import type { IndicatorDefinition, IndicatorParameter } from "@crimsoncowlabs/el-dorado-plugin-api";
import { alignPoints, defineIndicator, MAX_LOOKBACK_BARS, type IndicatorRegistry } from "./registry.js";
import { bollinger, ema, macd, rsi, sma, vwap } from "./maths.js";
import {
  atrOf,
  cci,
  dmi,
  emaOf,
  highestOf,
  lowestOf,
  mfi,
  midpointOf,
  obv,
  parabolicSar,
  shift,
  smaOf,
  stochastic,
  stochRsi,
  supertrend,
  williamsR,
  wmaOf,
  type Series,
} from "./series.js";

/** The longest length the dialog takes for a core Indicator. */
const MAX_LENGTH = 1000;

const length = (def: number, label = "Length", key = "length"): IndicatorParameter => ({
  key,
  label,
  type: "integer",
  default: def,
  min: 1,
  max: MAX_LENGTH,
});

const numberParam = (key: string, label: string, def: number, min: number, max: number, step: number): IndicatorParameter => ({
  key,
  label,
  type: "number",
  default: def,
  min,
  max,
  step,
});

/** Ichimoku's longest displacement: its cloud reaches one bar fewer past the last bar. */
const MAX_DISPLACEMENT = 250;

/** A value per bar only where `keep` says, null elsewhere: one trend's stretches of a line. */
const onlyWhere = (values: Series, keep: (i: number) => boolean): Series => values.map((v, i) => (keep(i) ? v : null));

/** EMA, RSI and MACD smooth over every bar before a bar, so they never quite finish warming up:
 * they take every warmup bar the chart is served, as they always had, so their values are the
 * ones the chart drew before #162. */
const SMOOTHED_LOOKBACK = MAX_LOOKBACK_BARS;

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
    lookback: () => SMOOTHED_LOOKBACK,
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
    lookback: () => SMOOTHED_LOOKBACK,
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
      // A fast EMA no shorter than the slow one makes a meaningless line (#174).
      { key: "fast", label: "Fast length", type: "integer", default: 12, min: 1, max: MAX_LENGTH, lessThan: "slow" },
      { key: "slow", label: "Slow length", type: "integer", default: 26, min: 1, max: MAX_LENGTH },
      { key: "signal", label: "Signal length", type: "integer", default: 9, min: 1, max: MAX_LENGTH },
    ],
    outputs: [
      { key: "histogram", label: "Histogram", kind: "histogram", color: "#057d38", negativeColor: "#9e2a2a" },
      { key: "macd", label: "MACD", color: "#ff9900" },
      { key: "signal", label: "Signal", color: "#ffffff" },
    ],
    lookback: () => SMOOTHED_LOOKBACK,
    calculate: ({ bars, params }) => {
      const m = macd(bars, params.fast, params.slow, params.signal);
      return { macd: alignPoints(bars, m.macd), signal: alignPoints(bars, m.signal), histogram: alignPoints(bars, m.histogram) };
    },
  },
  // ---- #163: the rest of the built-in set, over the price ----
  {
    id: "wma",
    name: "Weighted Moving Average",
    shortName: "WMA",
    description: "An average of the closes weighted by how recent they are, the latest bar most.",
    placement: "price",
    parameters: [length(9)],
    outputs: [{ key: "wma", label: "WMA", color: "#2962ff" }],
    lookback: (p) => p.length,
    calculate: ({ bars, params }) => ({ wma: wmaOf(bars.map((b) => b.close), params.length) }),
  },
  {
    id: "keltner",
    name: "Keltner Channels",
    shortName: "KC",
    description: "An EMA of the closes with bands a number of Average True Ranges above and below it.",
    placement: "price",
    parameters: [length(20), numberParam("mult", "Multiplier", 2, 0.1, 10, 0.1), length(10, "ATR length", "atr_length")],
    outputs: [
      { key: "upper", label: "Upper", color: "#2962ff" },
      { key: "basis", label: "Basis", color: "#2962ff" },
      { key: "lower", label: "Lower", color: "#2962ff" },
    ],
    fills: [{ key: "background", label: "Background", from: "upper", to: "lower", color: "#2962ff" }],
    lookback: () => SMOOTHED_LOOKBACK,
    calculate: ({ bars, params }) => {
      const basis = emaOf(bars.map((b) => b.close), params.length);
      const atr = atrOf(bars, params.atr_length);
      const band = (sign: number): Series => basis.map((m, i) => (m === null || atr[i] === null ? null : m + sign * params.mult * (atr[i] as number)));
      return { upper: band(1), basis, lower: band(-1) };
    },
  },
  {
    id: "donchian",
    name: "Donchian Channels",
    shortName: "DC",
    description: "The highest high and lowest low of the last Length bars, and their midpoint.",
    placement: "price",
    parameters: [length(20)],
    outputs: [
      { key: "upper", label: "Upper", color: "#2962ff" },
      { key: "basis", label: "Basis", color: "#ff6d00" },
      { key: "lower", label: "Lower", color: "#2962ff" },
    ],
    fills: [{ key: "background", label: "Background", from: "upper", to: "lower", color: "#2196f3" }],
    lookback: (p) => p.length,
    calculate: ({ bars, params }) => ({
      upper: highestOf(bars.map((b) => b.high), params.length),
      basis: midpointOf(bars, params.length),
      lower: lowestOf(bars.map((b) => b.low), params.length),
    }),
  },
  {
    id: "ichimoku",
    name: "Ichimoku Cloud",
    shortName: "Ichimoku",
    description:
      "The conversion and base lines, the close drawn back as the lagging span, and the cloud between the two leading spans, drawn ahead of the price.",
    placement: "price",
    parameters: [
      length(9, "Conversion line length", "conversion"),
      length(26, "Base line length", "base"),
      length(52, "Leading span B length", "span_b"),
      { key: "displacement", label: "Displacement", type: "integer", default: 26, min: 1, max: MAX_DISPLACEMENT },
    ],
    outputs: [
      { key: "conversion", label: "Conversion line", color: "#2962ff" },
      { key: "base", label: "Base line", color: "#b71c1c" },
      { key: "lagging", label: "Lagging span", color: "#43a047" },
      { key: "span_a", label: "Leading span A", color: "#a5d6a7" },
      { key: "span_b", label: "Leading span B", color: "#ef9a9a" },
    ],
    fills: [{ key: "cloud", label: "Cloud", from: "span_a", to: "span_b", color: "#43a047", negativeColor: "#f44336" }],
    // The leading span B at a bar is the midpoint of span_b bars ending displacement - 1 bars before it.
    lookback: (p) => Math.max(p.conversion, p.base, p.span_b) + p.displacement - 1,
    // As TradingView draws it: the leading spans displacement - 1 bars ahead, and the lagging span as far back.
    ahead: (p) => p.displacement - 1,
    calculate: ({ bars, params }) => {
      const by = params.displacement - 1;
      const slots = bars.length + by;
      const conversion = midpointOf(bars, params.conversion);
      const base = midpointOf(bars, params.base);
      const spanA = conversion.map((c, i) => (c === null || base[i] === null ? null : (c + (base[i] as number)) / 2));
      return {
        conversion: shift(conversion, 0, slots),
        base: shift(base, 0, slots),
        lagging: shift(bars.map((b) => b.close), -by, slots),
        span_a: shift(spanA, by, slots),
        span_b: shift(midpointOf(bars, params.span_b), by, slots),
      };
    },
  },
  {
    id: "psar",
    name: "Parabolic SAR",
    shortName: "SAR",
    description: "A stop that trails the price and closes in on it as the trend goes on, flipping sides when the price crosses it.",
    placement: "price",
    parameters: [numberParam("start", "Start", 0.02, 0.001, 1, 0.01), numberParam("increment", "Increment", 0.02, 0.001, 1, 0.01), numberParam("max", "Maximum", 0.2, 0.001, 1, 0.01)],
    outputs: [{ key: "sar", label: "SAR", kind: "dots", color: "#2962ff" }],
    // Each value follows from every bar before it, as the smoothed averages' do.
    lookback: () => SMOOTHED_LOOKBACK,
    calculate: ({ bars, params }) => ({ sar: parabolicSar(bars, params.start, params.increment, params.max) }),
  },
  {
    id: "supertrend",
    name: "Supertrend",
    shortName: "Supertrend",
    description: "A line a number of Average True Ranges from the price, below it in an uptrend and above it in a downtrend.",
    placement: "price",
    parameters: [length(10, "ATR length", "atr_length"), numberParam("factor", "Factor", 3, 0.1, 20, 0.1)],
    outputs: [
      { key: "up", label: "Up trend", color: "#089981" },
      { key: "down", label: "Down trend", color: "#f23645" },
    ],
    lookback: () => SMOOTHED_LOOKBACK,
    calculate: ({ bars, params }) => {
      const s = supertrend(bars, params.atr_length, params.factor);
      return { up: onlyWhere(s.line, (i) => s.up[i]), down: onlyWhere(s.line, (i) => !s.up[i]) };
    },
  },
  // ---- #163: in their own panes ----
  {
    id: "stoch",
    name: "Stochastic",
    shortName: "Stoch",
    description: "Where the close is within the range of the last bars, from 0 to 100 (%K), and its average (%D).",
    placement: "pane",
    parameters: [length(14, "%K length", "k_length"), length(1, "%K smoothing", "k_smoothing"), length(3, "%D smoothing", "d_smoothing")],
    outputs: [
      { key: "k", label: "%K", color: "#2962ff" },
      { key: "d", label: "%D", color: "#ff6d00" },
    ],
    lookback: (p) => p.k_length + p.k_smoothing + p.d_smoothing - 2,
    calculate: ({ bars, params }) => stochastic(bars, params.k_length, params.k_smoothing, params.d_smoothing),
  },
  {
    id: "stoch-rsi",
    name: "Stochastic RSI",
    shortName: "Stoch RSI",
    description: "The Stochastic of the RSI: where the RSI is within its range of the last bars, from 0 to 100.",
    placement: "pane",
    parameters: [
      length(3, "K", "k_smoothing"),
      length(3, "D", "d_smoothing"),
      length(14, "RSI length", "rsi_length"),
      length(14, "Stochastic length", "stoch_length"),
    ],
    outputs: [
      { key: "k", label: "K", color: "#2962ff" },
      { key: "d", label: "D", color: "#ff6d00" },
    ],
    lookback: () => SMOOTHED_LOOKBACK,
    calculate: ({ bars, params }) => stochRsi(bars, params.rsi_length, params.stoch_length, params.k_smoothing, params.d_smoothing),
  },
  {
    id: "atr",
    name: "Average True Range",
    shortName: "ATR",
    description: "How far the price moves in a bar, gaps included, averaged with Wilder's smoothing.",
    placement: "pane",
    parameters: [length(14)],
    outputs: [{ key: "atr", label: "ATR", color: "#b71c1c" }],
    lookback: () => SMOOTHED_LOOKBACK,
    calculate: ({ bars, params }) => ({ atr: atrOf(bars, params.length) }),
  },
  {
    id: "dmi",
    name: "Directional Movement Index (ADX/DMI)",
    shortName: "DMI",
    description: "The strength of upward (+DI) and downward (-DI) moves, and of the trend either way (ADX).",
    placement: "pane",
    parameters: [length(14, "ADX smoothing", "adx_smoothing"), length(14, "DI length", "di_length")],
    outputs: [
      { key: "adx", label: "ADX", color: "#f50057" },
      { key: "plus_di", label: "+DI", color: "#2962ff" },
      { key: "minus_di", label: "-DI", color: "#ff6d00" },
    ],
    lookback: () => SMOOTHED_LOOKBACK,
    calculate: ({ bars, params }) => {
      const d = dmi(bars, params.di_length, params.adx_smoothing);
      return { adx: d.adx, plus_di: d.plus, minus_di: d.minus };
    },
  },
  {
    id: "cci",
    name: "Commodity Channel Index",
    shortName: "CCI",
    description: "How far the typical price is from its average, against its usual distance from it.",
    placement: "pane",
    parameters: [length(20)],
    outputs: [{ key: "cci", label: "CCI", color: "#2962ff" }],
    lookback: (p) => p.length,
    calculate: ({ bars, params }) => ({ cci: cci(bars, params.length) }),
  },
  {
    id: "obv",
    name: "On-Balance Volume",
    shortName: "OBV",
    description: "A running total of volume, added on up closes and taken off on down ones, from the first bar loaded.",
    placement: "pane",
    parameters: [],
    outputs: [{ key: "obv", label: "OBV", color: "#2962ff" }],
    lookback: () => 0,
    calculate: ({ bars }) => ({ obv: obv(bars) }),
  },
  {
    id: "mfi",
    name: "Money Flow Index",
    shortName: "MFI",
    description: "An RSI of the typical price weighted by volume, from 0 to 100.",
    placement: "pane",
    parameters: [length(14)],
    outputs: [{ key: "mfi", label: "MF", color: "#7e57c2" }],
    lookback: (p) => p.length,
    calculate: ({ bars, params }) => ({ mfi: mfi(bars, params.length) }),
  },
  {
    id: "willr",
    name: "Williams %R",
    shortName: "%R",
    description: "Where the close is below the highest high of the last bars, from 0 to -100.",
    placement: "pane",
    parameters: [length(14)],
    outputs: [{ key: "willr", label: "%R", color: "#7e57c2" }],
    lookback: (p) => p.length,
    calculate: ({ bars, params }) => ({ willr: williamsR(bars, params.length) }),
  },
  {
    id: "volume",
    name: "Volume",
    shortName: "Vol",
    description: "Each bar's volume, in the up colour on a bar that closed at or above its open, and its moving average.",
    placement: "pane",
    parameters: [length(20, "MA length")],
    outputs: [
      { key: "up", label: "Up volume", kind: "histogram", color: "#26a69a" },
      { key: "down", label: "Down volume", kind: "histogram", color: "#ef5350" },
      { key: "ma", label: "Volume MA", color: "#2962ff" },
    ],
    lookback: (p) => p.length,
    calculate: ({ bars, params }) => ({
      up: bars.map((b) => (b.close >= b.open ? b.volume : null)),
      down: bars.map((b) => (b.close < b.open ? b.volume : null)),
      ma: smaOf(bars.map((b) => b.volume), params.length),
    }),
  },
];

/** Registers the core's own Indicators, always available, under their own ids. */
export function registerCoreIndicators(registry: IndicatorRegistry): void {
  for (const definition of CORE_INDICATORS) {
    const checked = defineIndicator(definition);
    registry.register({ key: checked.id, enabled: () => true, definition: checked });
  }
}
