import { describe, expect, it } from "vitest";
import {
  activePreset,
  addCompare,
  addIndicator,
  canReadFrom,
  CHART_WINDOWS,
  dependantsOf,
  MAX_CHAIN_LENGTH,
  COPY_COLORS,
  MAX_CHART_INDICATORS,
  MAX_CHART_OVERLAYS,
  DEFAULT_CHART_STATE,
  MAX_PROFILE_ROWS,
  MIN_PROFILE_ROWS,
  pickInterval,
  pickPreset,
  readChartState,
  removeCompare,
  removeIndicator,
  requestedInterval,
  overlaySettings,
  setOverlayChoice,
  toggleOverlay,
  toggleOverlayPart,
  updateIndicator,
  WINDOW_INTERVAL,
  type ChartState,
} from "./chartState";
import { MAX_COMPARED } from "./chartCompare";

// #158: a chart widget's state is saved in its Workspace entry and read back here.
describe("readChartState", () => {
  it("defaults a widget saved before #158 to 6M daily candles with SMA20, as the chart opened before", () => {
    expect(readChartState(undefined)).toEqual(DEFAULT_CHART_STATE);
    expect(DEFAULT_CHART_STATE).toMatchObject({
      window: "6M",
      interval: "1D",
      chartType: "candles",
      indicators: [{ indicator: "sma", params: { length: 20 } }],
      ext: false,
      view: null,
    });
  });

  it("reads back everything it saves", () => {
    const state: ChartState = {
      interval: "5m",
      window: "1D",
      view: { range: { from: 100, to: 200 } },
      chartType: "line",
      indicators: [
        { id: "rsi-1", indicator: "rsi", params: { length: 9 }, styles: { rsi: { color: "#123456", width: 2 } } },
        { id: "example:momentum-1", indicator: "example:momentum", params: {}, styles: {} },
      ],
      ext: true,
      paneSizes: { price: 3, "rsi-1": 1 },
      overlays: ["insider", "example:proverbs"],
      overlaySettings: { "options-levels": { choice: "2027-01-15", off: ["implied-move"] } },
      compare: ["SPY", "BTC-USD"],
      volumeProfile: { on: true, rows: 40 },
      tpo: true,
      brokerLines: false,
      backtestTrades: false,
    };

    expect(readChartState(JSON.parse(JSON.stringify(state)))).toEqual(state);
    expect(readChartState({ ...state, view: { latest: { bars: 80 } } }).view).toEqual({ latest: { bars: 80 } });
    expect(readChartState({ ...state, view: { latest: { from: 1_700_000_000 } } }).view).toEqual({ latest: { from: 1_700_000_000 } });
  });

  it("drops what it doesn't know, field by field", () => {
    const state = readChartState({
      interval: "3m",
      window: "2W",
      view: { range: { from: 5, to: 1 } },
      chartType: "renko",
      indicators: ["SMA20", "PINE", "SMA20", { id: "x" }, { id: "a b", indicator: "sma" }],
      ext: "yes",
      paneSizes: { price: 2, RSI: -1, MACD: "big" },
    });

    expect(state).toEqual({ ...DEFAULT_CHART_STATE, paneSizes: { price: 2 } });
  });

  it("drops a copy's parameters and styles it can't use, keeping the rest", () => {
    const [copy] = readChartState({
      indicators: [
        { id: "sma-1", indicator: "sma", params: { length: 50, mult: "2" }, styles: { sma: { color: "red", width: 9 }, x: { width: 3 } } },
      ],
    }).indicators;
    expect(copy).toEqual({ id: "sma-1", indicator: "sma", params: { length: 50 }, styles: { x: { width: 3 } } });
  });

  // #162: today's eight fixed toggles, saved by name before, come back as copies of the registered
  // Indicators, in their old colours, each keeping its old name as its id (and its pane's size).
  it("reads the eight Indicators saved before #162 as copies of the registered ones", () => {
    const state = readChartState({
      indicators: ["SMA20", "SMA50", "SMA200", "EMA20", "VWAP", "BOLL", "RSI", "MACD"],
      paneSizes: { RSI: 0.5, MACD: 0.7 },
    });
    expect(state.indicators).toEqual([
      { id: "SMA20", indicator: "sma", params: { length: 20 }, styles: {} },
      { id: "SMA50", indicator: "sma", params: { length: 50 }, styles: { sma: { color: "#4fc3f7" } } },
      { id: "SMA200", indicator: "sma", params: { length: 200 }, styles: { sma: { color: "#ba68c8" } } },
      { id: "EMA20", indicator: "ema", params: { length: 20 }, styles: {} },
      { id: "VWAP", indicator: "vwap", params: {}, styles: {} },
      { id: "BOLL", indicator: "bb", params: { length: 20, mult: 2 }, styles: {} },
      { id: "RSI", indicator: "rsi", params: { length: 14 }, styles: {} },
      { id: "MACD", indicator: "macd", params: { fast: 12, slow: 26, signal: 9 }, styles: {} },
    ]);
    expect(state.paneSizes).toEqual({ RSI: 0.5, MACD: 0.7 });
  });

  it("keeps an empty list of Indicators empty", () => {
    expect(readChartState({ indicators: [] }).indicators).toEqual([]);
  });

  it("keeps a window at its own Bar Interval", () => {
    expect(readChartState({ window: "1D", interval: "1W" }).interval).toBe("5m");
  });

  it.each([
    ["1D", "1m"],
    ["5D", "30m"],
    ["1M", "4h"],
  ] as const)("reads back %s at %s, the Bar Interval that loads it (#159)", (window, interval) => {
    expect(readChartState({ window, interval })).toMatchObject({ window, interval });
  });

  it("puts right a Bar Interval saved with a window it doesn't load (#159)", () => {
    expect(readChartState({ window: "6M", interval: "4h" }).interval).toBe("1D");
    expect(readChartState({ window: "1M", interval: "1m" }).interval).toBe("1h");
  });
});

describe("zoom presets and the Bar Interval picker", () => {
  it.each(CHART_WINDOWS)("picking the %s preset loads that window at its own Bar Interval and its span", (window) => {
    const moved: ChartState = { ...DEFAULT_CHART_STATE, view: { range: { from: 1, to: 2 } } };

    const state = pickPreset(moved, window);

    expect(state).toMatchObject({ window, interval: WINDOW_INTERVAL[window], view: null });
    expect(activePreset(state)).toBe(window);
  });

  it("picking a Bar Interval keeps the view and loads that interval's bars", () => {
    const view = { range: { from: 1_700_000_000, to: 1_700_500_000 } };

    const state = pickInterval(DEFAULT_CHART_STATE, "1h", view);

    expect(state).toMatchObject({ interval: "1h", window: "1M", view });
    expect(activePreset(state)).toBeNull();
  });

  it.each([
    ["1m", "1D"],
    ["30m", "5D"],
    ["4h", "1M"],
  ] as const)("picking %s (#159) loads %s's span at that interval, and asks the server for it", (interval, window) => {
    const state = pickInterval(DEFAULT_CHART_STATE, interval, null);

    expect(state).toMatchObject({ interval, window });
    expect(requestedInterval(state)).toBe(interval);
  });

  it("asks for no interval when a window is shown at its own", () => {
    for (const window of CHART_WINDOWS) expect(requestedInterval(pickPreset(DEFAULT_CHART_STATE, window))).toBeUndefined();
  });

  it("picking the Bar Interval already shown changes nothing", () => {
    expect(pickInterval(DEFAULT_CHART_STATE, "1D", { latest: { bars: 5 } })).toBe(DEFAULT_CHART_STATE);
  });

  it.each([
    ["3m", "1D"],
    ["20m", "5D"],
    ["2h", "1M"],
    ["2D", "1Y"],
    ["3W", "5Y"],
  ] as const)("picking the typed %s (#207) loads %s's span at it, and asks the server for it", (interval, window) => {
    const state = pickInterval(DEFAULT_CHART_STATE, interval, null);

    expect(state).toMatchObject({ interval, window });
    expect(requestedInterval(state)).toBe(interval);
    expect(readChartState(JSON.parse(JSON.stringify(state)))).toMatchObject({ interval, window });
  });

  it("picks nothing that isn't an interval, and puts a saved one right", () => {
    expect(pickInterval(DEFAULT_CHART_STATE, "13h", null)).toBe(DEFAULT_CHART_STATE);
    expect(readChartState({ window: "1D", interval: "2h" })).toMatchObject({ window: "1D", interval: "5m" });
    expect(readChartState({ window: "1M", interval: "120m" })).toMatchObject({ window: "1M", interval: "1h" });
  });

});

// #162: any number of copies of a registered Indicator, each with its own parameters and colours.
describe("a chart's Indicator copies", () => {
  const sma = { key: "sma", outputs: [{ key: "sma", kind: "line", color: "#ffd966" }] };
  const macd = { key: "macd", outputs: [{ key: "histogram", kind: "histogram", color: "#057d38" }, { key: "macd", kind: "line", color: "#ff9900" }] };
  const empty: ChartState = { ...DEFAULT_CHART_STATE, indicators: [] };

  it("adds copies of one Indicator, each with its own id, a later one's line in the next colour", () => {
    const three = addIndicator(addIndicator(addIndicator(empty, sma), sma), sma);
    expect(three.indicators).toEqual([
      { id: "sma-1", indicator: "sma", params: {}, styles: {} },
      { id: "sma-2", indicator: "sma", params: {}, styles: { sma: { color: COPY_COLORS[1] } } },
      { id: "sma-3", indicator: "sma", params: {}, styles: { sma: { color: COPY_COLORS[2] } } },
    ]);
    // A histogram keeps its colours; the first line takes the next one.
    const two = addIndicator(addIndicator(empty, macd), macd);
    expect(two.indicators[1].styles).toEqual({ macd: { color: COPY_COLORS[1] } });
  });

  it("gives a new copy an id no other copy has, after one is removed", () => {
    const state = removeIndicator(addIndicator(addIndicator(empty, sma), sma), "sma-1");
    expect(addIndicator(state, sma).indicators.map((c) => c.id)).toEqual(["sma-2", "sma-1"]);
  });

  it("adds no more than MAX_CHART_INDICATORS", () => {
    let state = empty;
    for (let i = 0; i < MAX_CHART_INDICATORS + 3; i++) state = addIndicator(state, sma);
    expect(state.indicators).toHaveLength(MAX_CHART_INDICATORS);
  });

  it("edits one copy's parameters and styles, leaving the others", () => {
    const state = addIndicator(addIndicator(empty, sma), sma);
    const edited = updateIndicator(updateIndicator(state, "sma-2", { params: { length: 50 } }), "sma-2", { styles: { sma: { width: 3 } } });
    expect(edited.indicators).toEqual([
      { id: "sma-1", indicator: "sma", params: {}, styles: {} },
      { id: "sma-2", indicator: "sma", params: { length: 50 }, styles: { sma: { color: COPY_COLORS[1], width: 3 } } },
    ]);
  });

  it("removes a copy with its pane's saved size", () => {
    const state = { ...addIndicator(empty, macd), paneSizes: { price: 2, "macd-1": 0.5 } };
    expect(removeIndicator(state, "macd-1")).toMatchObject({ indicators: [], paneSizes: { price: 2 } });
  });
});

// #164: which Chart Overlays a chart has on, saved with it.
describe("a chart's Chart Overlays", () => {
  it("has earnings on by default, for a chart saved before #164 too", () => {
    expect(DEFAULT_CHART_STATE.overlays).toEqual(["earnings"]);
    expect(readChartState({ window: "1Y" }).overlays).toEqual(["earnings"]);
  });

  it("keeps none when all were turned off", () => {
    expect(readChartState({ overlays: [] }).overlays).toEqual([]);
  });

  it("reads back each key once, dropping what isn't one, up to the most a chart keeps", () => {
    expect(readChartState({ overlays: ["congress", 3, "congress", "a b", "example:proverbs"] }).overlays).toEqual(["congress", "example:proverbs"]);
    const many = Array.from({ length: MAX_CHART_OVERLAYS + 5 }, (_, i) => `p:o${i}`);
    expect(readChartState({ overlays: many }).overlays).toHaveLength(MAX_CHART_OVERLAYS);
  });

  it("turns one on after those already on, and off again", () => {
    const on = toggleOverlay(DEFAULT_CHART_STATE, "congress");
    expect(on.overlays).toEqual(["earnings", "congress"]);
    expect(toggleOverlay(on, "earnings").overlays).toEqual(["congress"]);
  });
});

describe("a levels Chart Overlay's settings (#192)", () => {
  it("are none picked and every part on by default, and on a chart saved before #192", () => {
    expect(DEFAULT_CHART_STATE.overlaySettings).toEqual({});
    expect(overlaySettings(readChartState({ window: "1Y" }), "options-levels")).toEqual({ off: [] });
  });

  it("pick a value and switch parts off and on, per Overlay, kept while it is off", () => {
    let state = setOverlayChoice(DEFAULT_CHART_STATE, "options-levels", "2027-01-15");
    state = toggleOverlayPart(state, "options-levels", "max-pain");
    expect(state.overlaySettings).toEqual({ "options-levels": { choice: "2027-01-15", off: ["max-pain"] } });
    expect(state.overlays).toEqual(["earnings"]);
    state = toggleOverlayPart(setOverlayChoice(state, "options-levels", undefined), "options-levels", "max-pain");
    expect(state.overlaySettings).toEqual({ "options-levels": { off: [] } });
  });

  it("drops what isn't a setting", () => {
    const read = readChartState({
      overlaySettings: {
        "options-levels": { choice: 7, off: ["max-pain", "max-pain", 3, "a b"] },
        "bad key!": { off: [] },
        insider: "on",
        "example:pivots": { choice: " ", off: "pivot" },
      },
    });
    expect(read.overlaySettings).toEqual({ "options-levels": { off: ["max-pain"] }, "example:pivots": { off: [] } });
    expect(readChartState({ overlaySettings: [] }).overlaySettings).toEqual({});
  });
});

describe("a chart's compared symbols (#168)", () => {
  it("compares none by default, and on a chart saved before #168", () => {
    expect(DEFAULT_CHART_STATE.compare).toEqual([]);
    expect(readChartState({ window: "1Y" }).compare).toEqual([]);
  });

  it("keeps each plausible symbol once, uppercased, at most MAX_COMPARED", () => {
    expect(readChartState({ compare: ["spy", "SPY", 3, "a b", "", "^GSPC", "btc-usd"] }).compare).toEqual(["SPY", "^GSPC", "BTC-USD"]);
    const many = Array.from({ length: MAX_COMPARED + 3 }, (_, i) => `S${i}`);
    expect(readChartState({ compare: many }).compare).toHaveLength(MAX_COMPARED);
    expect(readChartState({ compare: "SPY" }).compare).toEqual([]);
  });

  it("adds a symbol after those compared already, once, up to MAX_COMPARED, and removes one", () => {
    const one = addCompare(DEFAULT_CHART_STATE, "SPY");
    expect(one.compare).toEqual(["SPY"]);
    expect(addCompare(one, "SPY")).toBe(one);
    const two = addCompare(one, "QQQ");
    expect(two.compare).toEqual(["SPY", "QQQ"]);
    expect(removeCompare(two, "SPY").compare).toEqual(["QQQ"]);
    let full = DEFAULT_CHART_STATE;
    for (let i = 0; i < MAX_COMPARED; i++) full = addCompare(full, `S${i}`);
    expect(addCompare(full, "LAST")).toBe(full);
  });
});

describe("a chart's chart type and volume profile (#169)", () => {
  it("reads back every chart type, and keeps one it doesn't know as candles", () => {
    for (const chartType of ["candles", "hollow", "heikinAshi", "bars", "line", "step", "area", "baseline", "highLow", "columns"]) {
      expect(readChartState({ chartType }).chartType).toBe(chartType);
    }
    expect(readChartState({ chartType: "kagi" }).chartType).toBe("candles");
  });

  it("shows no volume profile by default, or on a chart saved before #169, at 24 rows", () => {
    expect(DEFAULT_CHART_STATE.volumeProfile).toEqual({ on: false, rows: 24 });
    expect(readChartState({ window: "1Y" }).volumeProfile).toEqual({ on: false, rows: 24 });
  });

  it("keeps a whole row count from MIN_PROFILE_ROWS to MAX_PROFILE_ROWS, put within them", () => {
    expect(readChartState({ volumeProfile: { on: true, rows: 50 } }).volumeProfile).toEqual({ on: true, rows: 50 });
    expect(readChartState({ volumeProfile: { on: true, rows: 1 } }).volumeProfile.rows).toBe(MIN_PROFILE_ROWS);
    expect(readChartState({ volumeProfile: { on: true, rows: 5000 } }).volumeProfile.rows).toBe(MAX_PROFILE_ROWS);
    expect(readChartState({ volumeProfile: { on: true, rows: 30.6 } }).volumeProfile.rows).toBe(31);
    expect(readChartState({ volumeProfile: { on: "yes", rows: "many" } }).volumeProfile).toEqual({ on: false, rows: 24 });
  });

  it("shows no TPO by default, or on a chart saved before #213, and keeps it switched on", () => {
    expect(DEFAULT_CHART_STATE.tpo).toBe(false);
    expect(readChartState({ window: "1Y" }).tpo).toBe(false);
    expect(readChartState({ tpo: true }).tpo).toBe(true);
    expect(readChartState({ tpo: "yes" }).tpo).toBe(false);
  });

  it("draws the order and position lines by default, or on a chart saved before #214, and keeps them switched off", () => {
    expect(DEFAULT_CHART_STATE.brokerLines).toBe(true);
    expect(readChartState({ window: "1Y" }).brokerLines).toBe(true);
    expect(readChartState({ brokerLines: false }).brokerLines).toBe(false);
    expect(readChartState({ brokerLines: "no" }).brokerLines).toBe(true);
  });

  it("marks a Backtest's trades by default, or on a chart saved before #205, and keeps them switched off", () => {
    expect(DEFAULT_CHART_STATE.backtestTrades).toBe(true);
    expect(readChartState({ window: "1Y" }).backtestTrades).toBe(true);
    expect(readChartState({ backtestTrades: false }).backtestTrades).toBe(false);
    expect(readChartState({ backtestTrades: "no" }).backtestTrades).toBe(true);
  });
});

describe("Indicators on Indicators (#209)", () => {
  const c = (id: string, source?: string) => ({ id, indicator: "sma", params: {}, styles: {}, ...(source && { source: { copy: source, output: "sma" } }) });
  const stateOf = (...indicators: ReturnType<typeof c>[]): ChartState => ({ ...DEFAULT_CHART_STATE, indicators, paneSizes: { a: 1, b: 2, c: 3 } });

  it("reads a copy's source back, dropping one that isn't another copy, goes round in a cycle or is too deep", () => {
    const read = (indicators: unknown[]) => readChartState({ ...DEFAULT_CHART_STATE, indicators }).indicators;
    expect(read([c("a"), c("b", "a")])).toEqual([c("a"), c("b", "a")]);
    expect(read([c("b", "gone"), c("x", "x")])).toEqual([c("b"), c("x")]);
    // A cycle: the first copy it is found from goes back to the price.
    expect(read([c("a", "b"), c("b", "a")])).toEqual([c("a"), c("b", "a")]);
    const chain = Array.from({ length: MAX_CHAIN_LENGTH + 1 }, (_, i) => c(`s${i}`, i > 0 ? `s${i - 1}` : undefined));
    const kept = read(chain);
    expect(kept.slice(0, MAX_CHAIN_LENGTH)).toEqual(chain.slice(0, MAX_CHAIN_LENGTH));
    expect(kept[MAX_CHAIN_LENGTH].source).toBeUndefined();
    expect(read([{ ...c("a"), source: { copy: "b" } }, c("b")])[0].source).toBeUndefined();
  });

  it("sets a source only where it is another copy that makes no cycle and no chain too long", () => {
    const state = stateOf(c("a"), c("b", "a"), c("c"));
    expect(canReadFrom(state.indicators, "a", "b")).toBe(false);
    expect(canReadFrom(state.indicators, "a", "a")).toBe(false);
    expect(canReadFrom(state.indicators, "a", "gone")).toBe(false);
    expect(canReadFrom(state.indicators, "c", "b")).toBe(true);
    expect(updateIndicator(state, "a", { source: { copy: "b", output: "sma" } })).toBe(state);
    const next = updateIndicator(state, "c", { source: { copy: "b", output: "sma" } });
    expect(next.indicators[2]).toEqual(c("c", "b"));
    expect(updateIndicator(next, "c", { source: null }).indicators[2]).toEqual(c("c"));
    // A chain of four above a copy two deep would be six.
    const long = stateOf(c("a"), c("b", "a"), c("x"), c("y", "x"), c("z", "y"), c("w", "z"));
    expect(canReadFrom(long.indicators, "x", "b")).toBe(false);
    expect(canReadFrom(long.indicators, "x", "a")).toBe(true);
  });

  it("removes a copy with every copy that reads it, directly or not, and their panes' sizes", () => {
    const state = stateOf(c("a"), c("b", "a"), c("c", "b"), c("d"));
    expect(dependantsOf(state.indicators, "a").map((x) => x.id)).toEqual(["b", "c"]);
    const next = removeIndicator(state, "a");
    expect(next.indicators).toEqual([c("d")]);
    expect(next.paneSizes).toEqual({});
  });
});
