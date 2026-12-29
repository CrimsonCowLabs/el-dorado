import { INDICATORS, type Indicator } from "./chartIndicators";

/**
 * A chart widget's saved state (#158): kept in its Workspace entry (`WidgetInstance.state`),
 * so it comes back after a reload and on another device. Everything here is plain JSON and
 * read back through readChartState(), which falls back to the default for anything missing
 * or unknown (a Workspace saved before #158, or by a later build).
 *
 * Bar Interval and Chart Window come apart here, as in TradingView (ADR-0028's amendment).
 * `window` is the Chart Window whose Price Bars are loaded: the zoom preset last picked, or
 * the Bar Interval's own window after the interval picker. `view` is null while the chart
 * shows that preset's span; it is set once the User pans or zooms, or picks a Bar Interval
 * (which keeps the visible span).
 */

/** The Bar Intervals the picker offers: the ones the Price Bar store holds or builds (1m, 30m
 * and 4h from #159). */
export const BAR_INTERVALS = ["1m", "5m", "15m", "30m", "1h", "4h", "1D", "1W", "1M"] as const;
export type BarInterval = (typeof BAR_INTERVALS)[number];

/** The Chart Windows, as zoom presets along the chart's bottom. */
export const CHART_WINDOWS = ["1D", "5D", "1M", "6M", "YTD", "1Y", "5Y", "MAX"] as const;
export type ChartWindow = (typeof CHART_WINDOWS)[number];

export const CHART_TYPES = ["candles", "bars", "line", "area"] as const;
export type ChartType = (typeof CHART_TYPES)[number];

/** The Bar Interval each Chart Window is served at, so a preset answers with the bars it always has. */
export const WINDOW_INTERVAL: Record<ChartWindow, BarInterval> = {
  "1D": "5m",
  "5D": "15m",
  "1M": "1h",
  "6M": "1D",
  YTD: "1D",
  "1Y": "1D",
  "5Y": "1W",
  MAX: "1M",
};

/** The Chart Window whose bars a Bar Interval picked on its own loads; older bars load on scroll.
 * 1m, 30m and 4h (#159) load the span of the window they sit beside, at their own interval. */
export const INTERVAL_WINDOW: Record<BarInterval, ChartWindow> = {
  "1m": "1D",
  "5m": "1D",
  "15m": "5D",
  "30m": "5D",
  "1h": "1M",
  "4h": "1M",
  "1D": "1Y",
  "1W": "5Y",
  "1M": "MAX",
};

/**
 * What the chart shows, once the User has moved it off a preset's span. `range` is a span
 * of bar times (UTC epoch seconds) left as it was. `latest` follows the newest bar, keeping
 * `bars` bars in view: what a chart scrolled to the right edge is saved as, so a reload a
 * day later shows today's bars rather than yesterday's span.
 */
export type ChartView = { range: { from: number; to: number } } | { latest: { bars: number } };

export type ChartState = {
  interval: BarInterval;
  window: ChartWindow;
  view: ChartView | null;
  chartType: ChartType;
  indicators: Indicator[];
  /** Extended-hours bars, dimmed, on the windows that offer them (eodgooch/OpenTerminal#216). */
  ext: boolean;
  /** Each pane's share of the chart's height, by pane (`price`, or an Indicator's own pane). */
  paneSizes: Record<string, number>;
};

export const DEFAULT_CHART_STATE: ChartState = {
  interval: "1D",
  window: "6M",
  view: null,
  chartType: "candles",
  indicators: ["SMA20"],
  ext: false,
  paneSizes: {},
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === "string" && (list as readonly string[]).includes(v);
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function readView(raw: unknown): ChartView | null {
  if (!isObject(raw)) return null;
  if (isObject(raw.range) && finite(raw.range.from) && finite(raw.range.to) && raw.range.from < raw.range.to) {
    return { range: { from: raw.range.from, to: raw.range.to } };
  }
  if (isObject(raw.latest) && finite(raw.latest.bars) && raw.latest.bars > 0) return { latest: { bars: raw.latest.bars } };
  return null;
}

/** A widget's saved chart state, every field checked and defaulted. */
export function readChartState(raw: unknown): ChartState {
  if (!isObject(raw)) return DEFAULT_CHART_STATE;
  const d = DEFAULT_CHART_STATE;
  const window = oneOf(CHART_WINDOWS, raw.window) ? raw.window : d.window;
  const indicators = Array.isArray(raw.indicators)
    ? [...new Set(raw.indicators.filter((i): i is Indicator => oneOf(INDICATORS, i)))]
    : d.indicators;
  const paneSizes: Record<string, number> = {};
  if (isObject(raw.paneSizes)) {
    for (const [pane, size] of Object.entries(raw.paneSizes)) if (finite(size) && size > 0) paneSizes[pane] = size;
  }
  return {
    // A window is loaded at its own Bar Interval, or at one picked that loads it (1m on 1D,
    // 30m on 5D, 4h on 1M, #159); a saved pair that is neither is put right.
    interval:
      oneOf(BAR_INTERVALS, raw.interval) && (INTERVAL_WINDOW[raw.interval] === window || WINDOW_INTERVAL[window] === raw.interval)
        ? raw.interval
        : WINDOW_INTERVAL[window],
    window,
    view: readView(raw.view),
    chartType: oneOf(CHART_TYPES, raw.chartType) ? raw.chartType : d.chartType,
    indicators,
    ext: typeof raw.ext === "boolean" ? raw.ext : d.ext,
    paneSizes,
  };
}

/** A Chart Window picked as a zoom preset: its Bar Interval and its span. */
export function pickPreset(state: ChartState, window: ChartWindow): ChartState {
  return { ...state, window, interval: WINDOW_INTERVAL[window], view: null };
}

/** A Bar Interval picked: the bars it loads, keeping `view`, what the chart showed until now. */
export function pickInterval(state: ChartState, interval: BarInterval, view: ChartView | null): ChartState {
  if (interval === state.interval) return state;
  return { ...state, interval, window: INTERVAL_WINDOW[interval], view };
}

/** The Bar Interval to ask the server for the chart's window at (#159): left out (undefined)
 * when it is the window's own, so every Chart Window asks as it did before. */
export function requestedInterval(state: Pick<ChartState, "interval" | "window">): BarInterval | undefined {
  return state.interval === WINDOW_INTERVAL[state.window] ? undefined : state.interval;
}

/** The zoom preset a chart is showing: its window, until the User moves the view off it. */
export function activePreset(state: ChartState): ChartWindow | null {
  return state.view === null ? state.window : null;
}

export function toggleIndicator(state: ChartState, indicator: Indicator): ChartState {
  const on = state.indicators.includes(indicator);
  return { ...state, indicators: on ? state.indicators.filter((i) => i !== indicator) : [...state.indicators, indicator] };
}
