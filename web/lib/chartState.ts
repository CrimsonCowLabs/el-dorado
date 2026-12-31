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

import { isBarIntervalName, windowOfInterval } from "./barInterval";
import { MAX_COMPARED } from "./chartCompare";
import { CHART_TYPES, type ChartType } from "./chartTypes";
import { normalizeSymbol } from "./symbol";

/** The Bar Intervals the picker offers as buttons: the ones the Price Bar store holds or builds
 * (1m, 30m and 4h from #159). */
export const BAR_INTERVALS = ["1m", "5m", "15m", "30m", "1h", "4h", "1D", "1W", "1M"] as const;
export type BuiltInBarInterval = (typeof BAR_INTERVALS)[number];
/** A Bar Interval: a built-in one, or one the User typed (#207, `3m`, `2h`, `2D`, `3W`), named as
 * barInterval.ts writes it. */
export type BarInterval = string;

/** The Chart Windows, as zoom presets along the chart's bottom. */
export const CHART_WINDOWS = ["1D", "5D", "1M", "6M", "YTD", "1Y", "5Y", "MAX"] as const;
export type ChartWindow = (typeof CHART_WINDOWS)[number];

export { CHART_TYPES, type ChartType };

/** The Bar Interval each Chart Window is served at, so a preset answers with the bars it always has. */
export const WINDOW_INTERVAL: Record<ChartWindow, BuiltInBarInterval> = {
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
export const INTERVAL_WINDOW: Record<BuiltInBarInterval, ChartWindow> = {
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

/** The Chart Window a Bar Interval loads: a built-in one's, or a typed one's by its length as the
 * built-in ones go (#207: 3m 1D, 20m 5D, 2h 1M, 2D 1Y, 3W 5Y). Null for one that isn't an interval. */
export function intervalWindow(interval: string): ChartWindow | null {
  if (Object.hasOwn(INTERVAL_WINDOW, interval)) return INTERVAL_WINDOW[interval as BuiltInBarInterval];
  return windowOfInterval(interval);
}

/** Whether an interval is a typed one rather than one of the picker's buttons. */
export function isCustomInterval(interval: string): boolean {
  return !(BAR_INTERVALS as readonly string[]).includes(interval) && isBarIntervalName(interval);
}

/**
 * What the chart shows, once the User has moved it off a preset's span. `range` is a span
 * of bar times (UTC epoch seconds) left as it was. `latest` follows the newest bar, keeping
 * `bars` bars in view: what a chart scrolled to the right edge is saved as, so a reload a
 * day later shows today's bars rather than yesterday's span. Or it follows the newest bar from
 * the bar time `from`: what a Bar Interval pick reaching the last bar is saved as (#184), since
 * how many of the new interval's bars that is isn't known until they load; once they are shown
 * it is saved as `bars` again.
 */
export type ChartView = { range: { from: number; to: number } } | { latest: { bars: number } } | { latest: { from: number } };

/** The line widths an Indicator's line can be drawn at. */
export const INDICATOR_WIDTHS = [1, 2, 3, 4] as const;
export type IndicatorWidth = (typeof INDICATOR_WIDTHS)[number];

/** How one of a copy's outputs is drawn, where the User changed it from the Indicator's own. */
export type IndicatorStyle = { color?: string; negativeColor?: string; width?: IndicatorWidth };

/**
 * One copy of a registered Indicator on the chart (#162): a chart can show any number, of the
 * same Indicator too, each with its own parameters and colours. `indicator` is the registered
 * Indicator's key ("sma", "example:momentum"); `id` is this copy's own, and names its pane in
 * `paneSizes` when it has one. A copy of an Indicator that isn't registered now (its Plugin is
 * switched off) is kept, and drawn again once it is.
 */
export type ChartIndicator = {
  id: string;
  indicator: string;
  /** Its parameters, by key; any left out are the Indicator's defaults. */
  params: Record<string, number>;
  /** Each output's style, by output key, where it isn't the Indicator's own. */
  styles: Record<string, IndicatorStyle>;
  /** What it is calculated from when it isn't the price (#209): another copy on the chart, by its
   * id, and which of that copy's outputs ("an SMA of the RSI"). Never itself or a cycle, along a
   * chain of at most MAX_CHAIN_LENGTH copies (readChartState drops a source that breaks that). */
  source?: IndicatorSource;
};

/** Another copy's output a copy is calculated from (#209). */
export type IndicatorSource = { copy: string; output: string };

/** The most Indicators one chart shows. */
export const MAX_CHART_INDICATORS = 50;

/** The most copies in one chain of sources, the copy itself included (the server's
 * indicators/chain.ts MAX_CHAIN_LENGTH): an SMA of an RSI is 2. */
export const MAX_CHAIN_LENGTH = 5;

export type ChartState = {
  interval: BarInterval;
  window: ChartWindow;
  view: ChartView | null;
  chartType: ChartType;
  indicators: ChartIndicator[];
  /** Extended-hours bars, dimmed, on the windows that offer them (eodgooch/OpenTerminal#216). */
  ext: boolean;
  /** Each pane's share of the chart's height, by pane (`price`, or an Indicator copy's id). */
  paneSizes: Record<string, number>;
  /**
   * The Chart Overlays turned on (#164), by key ("earnings", "example:proverbs"), in the order
   * they were turned on, which is their markers' rows from the bottom up. One that isn't
   * registered now (its Plugin is switched off) is kept, and marked again once it is.
   */
  overlays: string[];
  /**
   * Each levels Chart Overlay's settings on this chart (#192), by key: the value picked for its
   * setting (the Options Levels' expiry; none for its default, the nearest) and the parts the User
   * switched off (every part is on to start with). Kept while the Overlay is off too, so turning it
   * on again draws it as it was.
   */
  overlaySettings: Record<string, OverlaySettings>;
  /**
   * The symbols compared with the chart's own (#168), each drawn as its percent change from the
   * first bar in view, in the order they were added. The chart's own symbol, should it be one
   * (picked after it was compared), is kept but not drawn.
   */
  compare: string[];
  /** The visible-range volume profile (#169): shown or not, and how many price rows it has. */
  volumeProfile: VolumeProfileSettings;
  /** Whether the chart shows the TPO (#213): each day's market profile of regular hours. */
  tpo: boolean;
  /**
   * Whether the chart draws the User's working orders and open Positions in its symbol from their
   * Linked Portfolios (#214): on to start with, switched off here for this chart alone.
   */
  brokerLines: boolean;
  /**
   * Whether the chart marks a Backtest's trades (#205) when the Backtest widget has run its
   * symbol: on to start with, switched off here for this chart alone.
   */
  backtestTrades: boolean;
};

export type VolumeProfileSettings = { on: boolean; rows: number };

/** A levels Chart Overlay's settings on one chart (#192). */
export type OverlaySettings = { choice?: string; off: string[] };

/** The fewest and most rows a volume profile has, and how many it starts with (TradingView's 24). */
export const MIN_PROFILE_ROWS = 4;
export const MAX_PROFILE_ROWS = 200;
export const DEFAULT_PROFILE_ROWS = 24;

/** A row count as a profile keeps it: whole, from MIN_PROFILE_ROWS to MAX_PROFILE_ROWS. */
export function volumeProfileRows(rows: number): number {
  return Math.min(MAX_PROFILE_ROWS, Math.max(MIN_PROFILE_ROWS, Math.round(rows)));
}

export const DEFAULT_CHART_STATE: ChartState = {
  interval: "1D",
  window: "6M",
  view: null,
  chartType: "candles",
  indicators: [{ id: "SMA20", indicator: "sma", params: { length: 20 }, styles: {} }],
  ext: false,
  paneSizes: {},
  overlays: ["earnings"],
  overlaySettings: {},
  compare: [],
  volumeProfile: { on: false, rows: DEFAULT_PROFILE_ROWS },
  tpo: false,
  brokerLines: true,
  backtestTrades: true,
};

/** The most Chart Overlays one chart keeps turned on. */
export const MAX_CHART_OVERLAYS = 20;
/** The most parts a levels Overlay has (the server's MAX_OVERLAY_PARTS), and the longest value its setting keeps. */
const MAX_OVERLAY_PARTS = 20;
const MAX_OVERLAY_CHOICE = 200;

/**
 * The eight fixed Indicators before #162, as the copies of registered Indicators they became,
 * in their old colours. A copy keeps the old name as its id, so a saved RSI or MACD pane keeps its
 * size.
 */
const LEGACY_INDICATORS: Record<string, Omit<ChartIndicator, "id">> = {
  SMA20: { indicator: "sma", params: { length: 20 }, styles: {} },
  SMA50: { indicator: "sma", params: { length: 50 }, styles: { sma: { color: "#4fc3f7" } } },
  SMA200: { indicator: "sma", params: { length: 200 }, styles: { sma: { color: "#ba68c8" } } },
  EMA20: { indicator: "ema", params: { length: 20 }, styles: {} },
  VWAP: { indicator: "vwap", params: {}, styles: {} },
  BOLL: { indicator: "bb", params: { length: 20, mult: 2 }, styles: {} },
  RSI: { indicator: "rsi", params: { length: 14 }, styles: {} },
  MACD: { indicator: "macd", params: { fast: 12, slow: 26, signal: 9 }, styles: {} },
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
  if (isObject(raw.latest) && finite(raw.latest.from)) return { latest: { from: raw.latest.from } };
  return null;
}

const COLOR = /^#[0-9a-f]{6}$/i;
const ID = /^[A-Za-z0-9:_-]{1,64}$/;
/** An output's key, read loosely as a style's is. */
const OUTPUT_KEY = /^[A-Za-z0-9_]{1,64}$/;

function readStyle(raw: unknown): IndicatorStyle | null {
  if (!isObject(raw)) return null;
  const style: IndicatorStyle = {};
  if (typeof raw.color === "string" && COLOR.test(raw.color)) style.color = raw.color.toLowerCase();
  if (typeof raw.negativeColor === "string" && COLOR.test(raw.negativeColor)) style.negativeColor = raw.negativeColor.toLowerCase();
  if ((INDICATOR_WIDTHS as readonly unknown[]).includes(raw.width)) style.width = raw.width as IndicatorWidth;
  return Object.keys(style).length > 0 ? style : null;
}

/** One saved copy, or one of the eight names saved before #162; null for anything else. */
function readIndicator(raw: unknown): ChartIndicator | null {
  if (typeof raw === "string") {
    const legacy = Object.hasOwn(LEGACY_INDICATORS, raw) ? LEGACY_INDICATORS[raw] : undefined;
    return legacy ? { id: raw, ...structuredClone(legacy) } : null;
  }
  if (!isObject(raw) || typeof raw.id !== "string" || !ID.test(raw.id) || typeof raw.indicator !== "string" || !ID.test(raw.indicator)) {
    return null;
  }
  const params: Record<string, number> = {};
  if (isObject(raw.params)) for (const [key, value] of Object.entries(raw.params)) if (finite(value)) params[key] = value;
  const styles: Record<string, IndicatorStyle> = {};
  if (isObject(raw.styles)) {
    for (const [key, value] of Object.entries(raw.styles)) {
      const style = readStyle(value);
      if (style) styles[key] = style;
    }
  }
  const source = raw.source;
  const copy: ChartIndicator = { id: raw.id, indicator: raw.indicator, params, styles };
  if (isObject(source) && typeof source.copy === "string" && ID.test(source.copy) && typeof source.output === "string" && OUTPUT_KEY.test(source.output)) {
    copy.source = { copy: source.copy, output: source.output };
  }
  return copy;
}

function readIndicators(raw: unknown): ChartIndicator[] {
  if (!Array.isArray(raw)) return DEFAULT_CHART_STATE.indicators;
  const seen = new Set<string>();
  const out: ChartIndicator[] = [];
  for (const item of raw) {
    const copy = readIndicator(item);
    if (!copy || seen.has(copy.id) || out.length >= MAX_CHART_INDICATORS) continue;
    seen.add(copy.id);
    out.push(copy);
  }
  return withSourcesThatHold(out);
}

/** The copies with each source that isn't another copy on the chart, or that comes back round
 * to one it passed, or makes a chain longer than MAX_CHAIN_LENGTH, dropped (#209): that copy is
 * calculated from the price again. */
function withSourcesThatHold(copies: ChartIndicator[]): ChartIndicator[] {
  const byId = new Map(copies.map((c) => [c.id, c]));
  for (const copy of copies) {
    const seen = new Set([copy.id]);
    for (let at = copy.source; at; at = byId.get(at.copy)?.source) {
      if (!byId.has(at.copy) || seen.has(at.copy) || seen.size >= MAX_CHAIN_LENGTH) {
        delete copy.source;
        break;
      }
      seen.add(at.copy);
    }
  }
  return copies;
}

/** How many copies a copy's chain of sources is, the copy itself included: 1 on the price. */
function chainLength(copies: readonly ChartIndicator[], id: string): number {
  let length = 0;
  const seen = new Set<string>();
  for (let at: ChartIndicator | undefined = copies.find((c) => c.id === id); at && !seen.has(at.id); at = at.source && copies.find((c) => c.id === at!.source!.copy)) {
    seen.add(at.id);
    length++;
  }
  return length;
}

/** Every copy that reads `id`'s output (#209), whether directly or through another, nearest first. */
export function dependantsOf(copies: readonly ChartIndicator[], id: string): ChartIndicator[] {
  const out: ChartIndicator[] = [];
  const reached = new Set([id]);
  for (let i = -1; i < out.length; i++) {
    const from = i < 0 ? id : out[i].id;
    for (const c of copies) {
      if (c.source?.copy === from && !reached.has(c.id)) {
        reached.add(c.id);
        out.push(c);
      }
    }
  }
  return out;
}

/** The longest chain of copies reading `id`, it included: 1 when none does. */
function dependantHeight(copies: readonly ChartIndicator[], id: string, seen: Set<string> = new Set()): number {
  if (seen.has(id)) return 0;
  seen.add(id);
  let most = 0;
  for (const c of copies) if (c.source?.copy === id) most = Math.max(most, dependantHeight(copies, c.id, seen));
  seen.delete(id);
  return 1 + most;
}

/** Whether copy `id` can be calculated from `from`'s output (#209): another copy, not one that
 * reads `id` (a cycle), and keeping every chain through `id` to MAX_CHAIN_LENGTH copies. */
export function canReadFrom(copies: readonly ChartIndicator[], id: string, from: string): boolean {
  if (from === id || !copies.some((c) => c.id === from)) return false;
  if (dependantsOf(copies, id).some((c) => c.id === from)) return false;
  return chainLength(copies, from) + dependantHeight(copies, id) <= MAX_CHAIN_LENGTH;
}

/** The saved Chart Overlays: each a key once, at most MAX_CHART_OVERLAYS; the default when there
 * is no list (a chart saved before #164). */
function readOverlays(raw: unknown): string[] {
  if (!Array.isArray(raw)) return DEFAULT_CHART_STATE.overlays;
  const out: string[] = [];
  for (const key of raw) {
    if (typeof key === "string" && ID.test(key) && !out.includes(key) && out.length < MAX_CHART_OVERLAYS) out.push(key);
  }
  return out;
}

/** The saved levels Overlays' settings (#192): for each Overlay key, a picked value and the parts
 * switched off, each a part id once; none when there are none (a chart saved before #192). */
function readOverlaySettings(raw: unknown): Record<string, OverlaySettings> {
  if (!isObject(raw)) return {};
  const out: Record<string, OverlaySettings> = {};
  for (const [key, value] of Object.entries(raw).slice(0, MAX_CHART_OVERLAYS * 2)) {
    if (!ID.test(key) || !isObject(value)) continue;
    const off = Array.isArray(value.off) ? [...new Set(value.off.filter((p): p is string => typeof p === "string" && ID.test(p)))].slice(0, MAX_OVERLAY_PARTS) : [];
    const choice = typeof value.choice === "string" && value.choice.trim() !== "" ? value.choice.slice(0, MAX_OVERLAY_CHOICE) : undefined;
    out[key] = { ...(choice !== undefined && { choice }), off };
  }
  return out;
}

/** The saved compared symbols: each a plausible symbol once, at most MAX_COMPARED. */
function readCompare(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    const symbol = typeof item === "string" ? normalizeSymbol(item) : null;
    if (symbol && !out.includes(symbol) && out.length < MAX_COMPARED) out.push(symbol);
  }
  return out;
}

/** The saved volume volumeProfile: off at the default row count when there is none (a chart saved before #169). */
function readVolumeProfile(raw: unknown): VolumeProfileSettings {
  if (!isObject(raw)) return DEFAULT_CHART_STATE.volumeProfile;
  return {
    on: typeof raw.on === "boolean" ? raw.on : DEFAULT_CHART_STATE.volumeProfile.on,
    rows: finite(raw.rows) ? volumeProfileRows(raw.rows) : DEFAULT_CHART_STATE.volumeProfile.rows,
  };
}

/** A widget's saved chart state, every field checked and defaulted. */
export function readChartState(raw: unknown): ChartState {
  if (!isObject(raw)) return DEFAULT_CHART_STATE;
  const d = DEFAULT_CHART_STATE;
  const window = oneOf(CHART_WINDOWS, raw.window) ? raw.window : d.window;
  const indicators = readIndicators(raw.indicators);
  const paneSizes: Record<string, number> = {};
  if (isObject(raw.paneSizes)) {
    for (const [pane, size] of Object.entries(raw.paneSizes)) if (finite(size) && size > 0) paneSizes[pane] = size;
  }
  return {
    // A window is loaded at its own Bar Interval, or at one picked that loads it (1m on 1D,
    // 30m on 5D, 4h on 1M, #159; a typed one on its window, #207); a saved pair that is neither
    // is put right.
    interval:
      typeof raw.interval === "string" && (intervalWindow(raw.interval) === window || WINDOW_INTERVAL[window] === raw.interval)
        ? raw.interval
        : WINDOW_INTERVAL[window],
    window,
    view: readView(raw.view),
    chartType: oneOf(CHART_TYPES, raw.chartType) ? raw.chartType : d.chartType,
    indicators,
    ext: typeof raw.ext === "boolean" ? raw.ext : d.ext,
    paneSizes,
    overlays: readOverlays(raw.overlays),
    overlaySettings: readOverlaySettings(raw.overlaySettings),
    compare: readCompare(raw.compare),
    volumeProfile: readVolumeProfile(raw.volumeProfile),
    tpo: typeof raw.tpo === "boolean" ? raw.tpo : d.tpo,
    brokerLines: typeof raw.brokerLines === "boolean" ? raw.brokerLines : d.brokerLines,
    backtestTrades: typeof raw.backtestTrades === "boolean" ? raw.backtestTrades : d.backtestTrades,
  };
}

/** A symbol compared, after those already; nothing changes for one compared already or at MAX_COMPARED. */
export function addCompare(state: ChartState, symbol: string): ChartState {
  if (state.compare.includes(symbol) || state.compare.length >= MAX_COMPARED) return state;
  return { ...state, compare: [...state.compare, symbol] };
}

/** A compared symbol removed. */
export function removeCompare(state: ChartState, symbol: string): ChartState {
  return { ...state, compare: state.compare.filter((s) => s !== symbol) };
}

/** A Chart Overlay turned on (after those already on) or off. */
export function toggleOverlay(state: ChartState, key: string): ChartState {
  if (state.overlays.includes(key)) return { ...state, overlays: state.overlays.filter((k) => k !== key) };
  if (state.overlays.length >= MAX_CHART_OVERLAYS) return state;
  return { ...state, overlays: [...state.overlays, key] };
}

/** A levels Chart Overlay's settings on this chart: none picked and every part on, unless saved. */
export function overlaySettings(state: ChartState, key: string): OverlaySettings {
  return state.overlaySettings[key] ?? { off: [] };
}

/** A levels Chart Overlay's setting picked (an expiry), or put back to its default with undefined. */
export function setOverlayChoice(state: ChartState, key: string, choice: string | undefined): ChartState {
  const { off } = overlaySettings(state, key);
  return { ...state, overlaySettings: { ...state.overlaySettings, [key]: { ...(choice !== undefined && { choice }), off } } };
}

/** One part of a levels Chart Overlay switched off, or back on. */
export function toggleOverlayPart(state: ChartState, key: string, part: string): ChartState {
  const current = overlaySettings(state, key);
  const off = current.off.includes(part) ? current.off.filter((p) => p !== part) : [...current.off, part];
  return { ...state, overlaySettings: { ...state.overlaySettings, [key]: { ...current, off } } };
}

/** A Chart Window picked as a zoom preset: its Bar Interval and its span. */
export function pickPreset(state: ChartState, window: ChartWindow): ChartState {
  return { ...state, window, interval: WINDOW_INTERVAL[window], view: null };
}

/** A Bar Interval picked: the bars it loads, keeping `view`, what the chart showed until now. */
export function pickInterval(state: ChartState, interval: BarInterval, view: ChartView | null): ChartState {
  if (interval === state.interval) return state;
  const window = intervalWindow(interval);
  if (window === null) return state;
  return { ...state, interval, window, view };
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

/** The colours a new copy's first line takes when the chart already shows that Indicator, in turn,
 * so SMA 20, SMA 50 and SMA 200 start out apart. */
export const COPY_COLORS = ["#ffd966", "#4fc3f7", "#ba68c8", "#ff8a65", "#80cbc4", "#f06292", "#aed581"] as const;

/** A new copy's id: unique on its chart, and stable once saved. */
export function newIndicatorId(indicator: string, taken: readonly ChartIndicator[]): string {
  const base = indicator.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 40);
  for (let n = 1; ; n++) {
    const id = `${base}-${n}`;
    if (!taken.some((c) => c.id === id)) return id;
  }
}

/**
 * Adds a copy of an Indicator at its default parameters. A second copy of one the chart shows
 * already starts its first line in the next of COPY_COLORS. Nothing changes at MAX_CHART_INDICATORS.
 */
export function addIndicator(
  state: ChartState,
  info: { key: string; outputs: readonly { key: string; kind: string; color: string }[] }
): ChartState {
  if (state.indicators.length >= MAX_CHART_INDICATORS) return state;
  const copies = state.indicators.filter((c) => c.indicator === info.key).length;
  const firstLine = info.outputs.find((o) => o.kind === "line");
  const styles: Record<string, IndicatorStyle> = {};
  if (copies > 0 && firstLine) {
    const own = COPY_COLORS.indexOf(firstLine.color.toLowerCase() as (typeof COPY_COLORS)[number]);
    styles[firstLine.key] = { color: COPY_COLORS[(Math.max(0, own) + copies) % COPY_COLORS.length] };
  }
  const copy: ChartIndicator = { id: newIndicatorId(info.key, state.indicators), indicator: info.key, params: {}, styles };
  return { ...state, indicators: [...state.indicators, copy] };
}

/** A change to one copy, from the Indicators dialog: `source` another copy's output to calculate
 * it from (#209), or null for the price. */
export type IndicatorChange = { params?: Record<string, number>; styles?: Record<string, IndicatorStyle>; source?: IndicatorSource | null };

/** One copy's parameters or styles changed: each merges over its own, `styles` by output. Its
 * source is changed only to one it can read from (canReadFrom). */
export function updateIndicator(state: ChartState, id: string, change: IndicatorChange): ChartState {
  if (change.source && !canReadFrom(state.indicators, id, change.source.copy)) return state;
  return {
    ...state,
    indicators: state.indicators.map((c) => {
      if (c.id !== id) return c;
      const styles = { ...c.styles };
      for (const [key, style] of Object.entries(change.styles ?? {})) styles[key] = { ...styles[key], ...style };
      const next: ChartIndicator = { ...c, params: change.params ? { ...c.params, ...change.params } : c.params, styles };
      if (change.source) next.source = { ...change.source };
      else if (change.source === null) delete next.source;
      return next;
    }),
  };
}

/** A copy removed, with its pane's saved size, and every copy that reads its output (#209,
 * dependantsOf), which can't be calculated without it: the dialog asks first, naming them. */
export function removeIndicator(state: ChartState, id: string): ChartState {
  const gone = new Set([id, ...dependantsOf(state.indicators, id).map((c) => c.id)]);
  const paneSizes = { ...state.paneSizes };
  for (const pane of gone) delete paneSizes[pane];
  return { ...state, indicators: state.indicators.filter((c) => !gone.has(c.id)), paneSizes };
}
